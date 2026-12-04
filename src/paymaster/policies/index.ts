import { getAbiItem, toFunctionSelector, type AbiFunction, type Address, type Hex } from "viem";
import { ABIS } from "../../blockchain/abis/index.js";
import type { DiscoveredProtocol } from "../../blockchain/discovery/index.js";
import type { AppConfig } from "../../config/index.js";

export interface SponsorshipPolicyRule {
  contractName: "BrokexRouter" | "LongManager" | "BrokexVault";
  contractAddress: Address;
  functionName: "executeOrder" | "liquidateLong" | "processWithdrawals";
  selector: Hex;
}

export interface PolicyEvaluationResult {
  allowed: boolean;
  reason: string;
  rule?: SponsorshipPolicyRule;
}

function selectorFromAbi(abiName: "BrokexRouter" | "LongManager" | "BrokexVault", fnName: string): Hex {
  const item = getAbiItem({
    abi: ABIS[abiName],
    name: fnName,
  }) as AbiFunction | undefined;
  if (!item) {
    throw new Error(`Function ${fnName} not found in generated ${abiName} ABI`);
  }
  return toFunctionSelector(item);
}

export class PaymasterPolicyEngine {
  private readonly rulesByTargetAndSelector = new Map<string, SponsorshipPolicyRule>();
  private readonly blockedSelectors = new Set<string>();

  constructor(
    private readonly cfg: AppConfig,
    private readonly protocol: DiscoveredProtocol,
    private readonly approvedSmartAccount: Address
  ) {
    const allowedDefs: Array<{
      contractName: SponsorshipPolicyRule["contractName"];
      address: Address;
      functionName: SponsorshipPolicyRule["functionName"];
    }> = [
      {
        contractName: "BrokexRouter",
        address: protocol.contracts.router,
        functionName: "executeOrder",
      },
      {
        contractName: "LongManager",
        address: protocol.contracts.longManager,
        functionName: "liquidateLong",
      },
      {
        contractName: "BrokexVault",
        address: protocol.contracts.vault,
        functionName: "processWithdrawals",
      },
    ];

    for (const def of allowedDefs) {
      const selector = selectorFromAbi(def.contractName, def.functionName);
      const key = `${def.address.toLowerCase()}:${selector.toLowerCase()}`;
      this.rulesByTargetAndSelector.set(key, {
        contractName: def.contractName,
        contractAddress: def.address,
        functionName: def.functionName,
        selector,
      });
    }

    // Explicitly track forbidden selectors (SHORT & Aave & Admin) for clear audit diagnostics
    const shortFns = ["openShort", "closeShort", "addShortMargin", "liquidateShort", "executeRecall"];
    for (const fn of shortFns) {
      try {
        const target = fn.includes("Short") && !fn.includes("liquidate") && !fn.includes("Recall")
          ? "BrokexRouter"
          : "ShortManager";
        this.blockedSelectors.add(selectorFromAbi(target as "BrokexRouter", fn).toLowerCase());
      } catch {
        // ignore if on another contract
      }
    }
    try {
      this.blockedSelectors.add(selectorFromAbi("BrokexVault", "rebalanceAave").toLowerCase());
      this.blockedSelectors.add(selectorFromAbi("BrokexVault", "withdrawFromAaveOnDisable").toLowerCase());
    } catch {
      // ignore
    }
  }

  getAllowlist(): SponsorshipPolicyRule[] {
    return Array.from(this.rulesByTargetAndSelector.values());
  }

  evaluate(params: {
    chainId: number;
    smartAccount: Address;
    targetContract: Address;
    calldata: Hex;
    estimatedGasCostWei?: bigint;
    spentTodayWei?: bigint;
  }): PolicyEvaluationResult {
    if (params.chainId !== this.cfg.BASE_CHAIN_ID) {
      return {
        allowed: false,
        reason: `Chain ID ${params.chainId} rejected; only ${this.cfg.BASE_CHAIN_ID} allowed`,
      };
    }

    if (params.smartAccount.toLowerCase() !== this.approvedSmartAccount.toLowerCase()) {
      return {
        allowed: false,
        reason: `Smart Account ${params.smartAccount} is not the approved Keeper Smart Account (${this.approvedSmartAccount})`,
      };
    }

    if (!params.calldata || params.calldata.length < 10) {
      return { allowed: false, reason: "Invalid or empty calldata (missing 4-byte selector)" };
    }

    const selector = params.calldata.slice(0, 10).toLowerCase() as Hex;
    const targetLower = params.targetContract.toLowerCase();

    if (targetLower === this.protocol.contracts.registry.toLowerCase()) {
      return { allowed: false, reason: "Rejected: BrokexRegistry admin/config calls are never sponsored" };
    }
    if (targetLower === this.protocol.contracts.shortManager.toLowerCase() && !this.cfg.SHORT_ENABLED) {
      return { allowed: false, reason: "Rejected: ShortManager operations are disabled (SHORT_ENABLED=false)" };
    }
    if (this.blockedSelectors.has(selector)) {
      return { allowed: false, reason: `Rejected: selector ${selector} is explicitly blocked (SHORT/Aave/Admin)` };
    }

    const rule = this.rulesByTargetAndSelector.get(`${targetLower}:${selector}`);
    if (!rule) {
      return {
        allowed: false,
        reason: `Rejected: target ${params.targetContract} + selector ${selector} is not on the approved Keeper allowlist`,
      };
    }

    if (
      params.estimatedGasCostWei !== undefined &&
      params.spentTodayWei !== undefined &&
      params.spentTodayWei + params.estimatedGasCostWei > this.cfg.PAYMASTER_DAILY_BUDGET_WEI
    ) {
      return {
        allowed: false,
        reason: `Rejected: daily Paymaster budget exceeded (${params.spentTodayWei} + ${params.estimatedGasCostWei} > ${this.cfg.PAYMASTER_DAILY_BUDGET_WEI})`,
      };
    }

    return {
      allowed: true,
      reason: `Allowed: ${rule.contractName}.${rule.functionName} (${rule.selector})`,
      rule,
    };
  }
}
