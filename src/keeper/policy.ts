import { getAbiItem, toFunctionSelector, type AbiFunction, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ABIS } from "../blockchain/abis/index.js";
import type { DiscoveredProtocol } from "../blockchain/discovery/index.js";
import type { AppConfig } from "../config/index.js";

export interface KeeperAllowlistRule {
  contractName: "BrokexRouter" | "LongManager" | "BrokexVault";
  contractAddress: Address;
  functionName: "executeOrder" | "liquidateLong" | "processWithdrawals";
  selector: Hex;
}

export interface KeeperPolicyResult {
  allowed: boolean;
  reason: string;
  rule?: KeeperAllowlistRule;
}

function selectorFromAbi(abiName: "BrokexRouter" | "LongManager" | "BrokexVault", fnName: string): Hex {
  const item = getAbiItem({ abi: ABIS[abiName], name: fnName }) as AbiFunction | undefined;
  if (!item) {
    throw new Error(`Function ${fnName} not found in generated ${abiName} ABI`);
  }
  return toFunctionSelector(item);
}

/**
 * Enforces strict separation between Wallet 1 (Owner/Treasury) and Wallet 2 (Keeper EOA),
 * and validates all target contracts and selectors in both DIRECT and PAYMASTER modes.
 */
export function assertKeeperNotOwnerOrTreasury(
  cfg: AppConfig,
  protocol: DiscoveredProtocol | null
): Address | null {
  let derivedAddress: Address | null = cfg.KEEPER_SIGNER_ADDRESS;
  const pk = cfg.KEEPER_SIGNER_PRIVATE_KEY.trim();
  if (pk) {
    const normalizedPk = (pk.startsWith("0x") ? pk : `0x${pk}`) as Hex;
    const account = privateKeyToAccount(normalizedPk);
    if (
      cfg.KEEPER_SIGNER_ADDRESS &&
      account.address.toLowerCase() !== cfg.KEEPER_SIGNER_ADDRESS.toLowerCase()
    ) {
      throw new Error(
        `SECURITY VIOLATION: KEEPER_SIGNER_ADDRESS (${cfg.KEEPER_SIGNER_ADDRESS}) does not match KEEPER_SIGNER_PRIVATE_KEY (${account.address})`
      );
    }
    derivedAddress = account.address;
  }

  if (derivedAddress) {
    const forbidden = [
      cfg.OWNER_ADDRESS,
      cfg.TREASURY_ADDRESS,
      protocol?.contracts.owner,
      protocol?.contracts.treasury,
    ].filter((a): a is Address => Boolean(a));

    for (const addr of forbidden) {
      if (derivedAddress.toLowerCase() === addr.toLowerCase()) {
        throw new Error(
          `SECURITY VIOLATION: Keeper EOA (${derivedAddress}) must NEVER reuse Owner or Treasury address (${addr}).`
        );
      }
    }
  }

  return derivedAddress;
}

export class KeeperAllowlistPolicy {
  private readonly rules = new Map<string, KeeperAllowlistRule>();
  private readonly blockedSelectors = new Set<string>();

  constructor(
    private readonly cfg: AppConfig,
    private readonly protocol: DiscoveredProtocol
  ) {
    const defs: Array<{
      contractName: KeeperAllowlistRule["contractName"];
      address: Address;
      functionName: KeeperAllowlistRule["functionName"];
    }> = [
      { contractName: "BrokexRouter", address: protocol.contracts.router, functionName: "executeOrder" },
      { contractName: "LongManager", address: protocol.contracts.longManager, functionName: "liquidateLong" },
      { contractName: "BrokexVault", address: protocol.contracts.vault, functionName: "processWithdrawals" },
    ];

    for (const def of defs) {
      const selector = selectorFromAbi(def.contractName, def.functionName);
      this.rules.set(`${def.address.toLowerCase()}:${selector.toLowerCase()}`, {
        contractName: def.contractName,
        contractAddress: def.address,
        functionName: def.functionName,
        selector,
      });
    }

    for (const [abiName, fn] of [
      ["BrokexRouter", "openShort"],
      ["BrokexRouter", "closeShort"],
      ["BrokexRouter", "addShortMargin"],
      ["ShortManager", "liquidateShort"],
      ["ShortManager", "executeRecall"],
      ["BrokexVault", "rebalanceAave"],
      ["BrokexVault", "withdrawFromAaveOnDisable"],
    ] as const) {
      try {
        this.blockedSelectors.add(selectorFromAbi(abiName as "BrokexRouter", fn).toLowerCase());
      } catch {
        // ignore
      }
    }
  }

  getAllowlist(): KeeperAllowlistRule[] {
    return Array.from(this.rules.values());
  }

  evaluate(params: { chainId: number; targetContract: Address; calldata: Hex }): KeeperPolicyResult {
    if (params.chainId !== this.cfg.BASE_CHAIN_ID) {
      return {
        allowed: false,
        reason: `Chain ID ${params.chainId} rejected; only ${this.cfg.BASE_CHAIN_ID} allowed`,
      };
    }

    if (!params.calldata || params.calldata.length < 10) {
      return { allowed: false, reason: "Invalid or empty calldata (missing 4-byte selector)" };
    }

    const selector = params.calldata.slice(0, 10).toLowerCase() as Hex;
    const targetLower = params.targetContract.toLowerCase();

    if (targetLower === this.protocol.contracts.registry.toLowerCase()) {
      return { allowed: false, reason: "Rejected: BrokexRegistry admin/config calls are never allowed for Keeper" };
    }
    if (targetLower === this.protocol.contracts.shortManager.toLowerCase() && !this.cfg.SHORT_ENABLED) {
      return { allowed: false, reason: "Rejected: ShortManager operations are disabled (SHORT_ENABLED=false)" };
    }
    if (this.blockedSelectors.has(selector)) {
      return { allowed: false, reason: `Rejected: selector ${selector} is explicitly blocked (SHORT/Aave/Admin)` };
    }

    const rule = this.rules.get(`${targetLower}:${selector}`);
    if (!rule) {
      return {
        allowed: false,
        reason: `Rejected: target ${params.targetContract} + selector ${selector} is not on the approved Keeper allowlist`,
      };
    }

    return {
      allowed: true,
      reason: `Allowed: ${rule.contractName}.${rule.functionName} (${rule.selector})`,
      rule,
    };
  }
}
