import {
  decodeEventLog,
  encodeFunctionData,
  http,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { createSmartAccountClient } from "permissionless/clients";
import { ABIS } from "../../blockchain/abis/index.js";
import { simulateAbiContract } from "../../blockchain/contracts/index.js";
import type { DiscoveredProtocol } from "../../blockchain/discovery/index.js";
import type { AppConfig } from "../../config/index.js";
import type { Repositories } from "../../database/repositories/index.js";
import type { RealtimeEventBus } from "../../websocket/index.js";
import type { Logger } from "../../utils/logger.js";
import { CdpBundlerService } from "../bundler/index.js";
import { PaymasterPolicyEngine } from "../policies/index.js";
import { initializeKeeperSmartAccount, type KeeperSmartAccountHandle } from "../smart-account/index.js";
import { CdpPaymasterService } from "../sponsorship/index.js";

export interface KeeperOperationInput {
  opKey: string;
  targetContract: Address;
  abiName: "BrokexRouter" | "LongManager" | "BrokexVault";
  functionName: "executeOrder" | "liquidateLong" | "processWithdrawals";
  args: readonly unknown[];
}

export interface KeeperExecutionResult {
  opKey: string;
  executed: boolean;
  dryRun: boolean;
  status: "DRY_RUN" | "SUCCESS" | "REVERTED" | "REJECTED" | "SKIPPED_LOCKED" | "SIMULATION_FAILED" | "FAILED";
  userOpHash?: string;
  txHash?: string;
  gasUsed?: string;
  actualGasCostWei?: string;
  reason?: string;
}

export class SponsoredTransactionManager {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly publicClient: PublicClient,
    private readonly cfg: AppConfig,
    private readonly protocol: DiscoveredProtocol,
    private readonly repos: Repositories,
    private readonly bus: RealtimeEventBus,
    private readonly logger: Logger,
    public readonly accountHandle: KeeperSmartAccountHandle,
    public readonly policyEngine: PaymasterPolicyEngine,
    public readonly paymasterService: CdpPaymasterService,
    public readonly bundlerService: CdpBundlerService
  ) {}

  static async create(params: {
    publicClient: PublicClient;
    cfg: AppConfig;
    protocol: DiscoveredProtocol;
    repos: Repositories;
    bus: RealtimeEventBus;
    logger: Logger;
  }) {
    const accountHandle = await initializeKeeperSmartAccount(
      params.publicClient,
      params.cfg,
      params.logger
    );
    const policyEngine = new PaymasterPolicyEngine(
      params.cfg,
      params.protocol,
      accountHandle.smartAccountAddress
    );
    const paymasterService = new CdpPaymasterService(
      params.publicClient,
      params.cfg,
      params.logger
    );
    const bundlerService = new CdpBundlerService(
      params.publicClient,
      params.cfg,
      params.logger
    );

    await Promise.all([
      bundlerService.verifyStartupCompatibility(accountHandle.entryPointAddress),
      paymasterService.verifyEndpoint(accountHandle.entryPointAddress),
    ]);

    return new SponsoredTransactionManager(
      params.publicClient,
      params.cfg,
      params.protocol,
      params.repos,
      params.bus,
      params.logger,
      accountHandle,
      policyEngine,
      paymasterService,
      bundlerService
    );
  }

  /**
   * Serializes all Smart Account UserOperation submissions to prevent concurrent nonce conflicts.
   */
  executeSponsoredOperation(input: KeeperOperationInput): Promise<KeeperExecutionResult> {
    const run = this.queue.then(() => this._executeInternal(input));
    this.queue = run.catch((): void => undefined);
    return run;
  }

  private async _executeInternal(input: KeeperOperationInput): Promise<KeeperExecutionResult> {
    const abi = ABIS[input.abiName] as Abi;
    const calldata = encodeFunctionData({
      abi,
      functionName: input.functionName,
      args: input.args as unknown[],
    });
    const selector = calldata.slice(0, 10) as Hex;
    const isDryRun = this.cfg.BOT_DRY_RUN || !this.cfg.BOT_EXECUTION_ENABLED;

    // 1. Check restrictive Paymaster policy BEFORE acquiring lock or requesting sponsorship
    const stats = this.repos.infra.getPaymasterStats();
    const policy = this.policyEngine.evaluate({
      chainId: this.cfg.BASE_CHAIN_ID,
      smartAccount: this.accountHandle.smartAccountAddress,
      targetContract: input.targetContract,
      calldata,
      spentTodayWei: BigInt(stats.spentTodayWei),
    });

    if (!policy.allowed) {
      this.repos.infra.recordPaymasterOperation({
        opKey: input.opKey,
        chainId: this.cfg.BASE_CHAIN_ID,
        smartAccount: this.accountHandle.smartAccountAddress,
        targetContract: input.targetContract,
        functionSelector: selector,
        policyAllowed: false,
        policyReason: policy.reason,
        sponsorshipRequested: false,
        sponsorshipGranted: false,
        errorMessage: policy.reason,
      });
      return {
        opKey: input.opKey,
        executed: false,
        dryRun: isDryRun,
        status: "REJECTED",
        reason: policy.reason,
      };
    }

    // 2. Acquire persistent idempotency lock in SQLite
    const locked = this.repos.infra.acquireUserOpLock({
      opKey: input.opKey,
      chainId: this.cfg.BASE_CHAIN_ID,
      smartAccount: this.accountHandle.smartAccountAddress,
      entryPoint: this.accountHandle.entryPointAddress,
      targetContract: input.targetContract,
      functionSelector: selector,
      functionName: `${input.abiName}.${input.functionName}`,
      calldataHex: calldata,
      dryRun: isDryRun,
    });

    if (!locked) {
      return {
        opKey: input.opKey,
        executed: false,
        dryRun: isDryRun,
        status: "SKIPPED_LOCKED",
        reason: "Operation already pending, submitted, or completed",
      };
    }

    // 3. Simulate contract call from the Keeper Smart Account address before requesting sponsorship
    try {
      await simulateAbiContract(this.publicClient, {
        address: input.targetContract,
        abi,
        functionName: input.functionName,
        args: input.args as unknown[],
        account: this.accountHandle.smartAccountAddress,
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.repos.infra.updateUserOp(input.opKey, {
        executionStatus: "FAILED",
        sponsorshipStatus: isDryRun ? "DRY_RUN" : "REJECTED",
        revertReason: `Simulation reverted: ${reason}`,
      });
      return {
        opKey: input.opKey,
        executed: false,
        dryRun: isDryRun,
        status: "SIMULATION_FAILED",
        reason,
      };
    }

    // 4. Dry-run safeguard (default mode during development & pre-authorization)
    if (isDryRun) {
      this.repos.infra.updateUserOp(input.opKey, {
        executionStatus: "DRY_RUN",
        sponsorshipStatus: "DRY_RUN",
      });
      this.repos.infra.recordPaymasterOperation({
        opKey: input.opKey,
        chainId: this.cfg.BASE_CHAIN_ID,
        smartAccount: this.accountHandle.smartAccountAddress,
        targetContract: input.targetContract,
        functionSelector: selector,
        policyAllowed: true,
        policyReason: `${policy.reason} [DRY_RUN]`,
        sponsorshipRequested: false,
        sponsorshipGranted: false,
      });
      this.bus.broadcast("paymaster:operation", {
        opKey: input.opKey,
        functionName: `${input.abiName}.${input.functionName}`,
        status: "DRY_RUN",
        targetContract: input.targetContract,
      });
      return {
        opKey: input.opKey,
        executed: false,
        dryRun: true,
        status: "DRY_RUN",
        reason: "Simulated successfully; skipped broadcast because BOT_DRY_RUN=true or BOT_EXECUTION_ENABLED=false",
      };
    }

    // 5. Strict Paymaster requirement: NEVER silently fall back to unsponsored EOA transactions
    if (
      this.cfg.PAYMASTER_REQUIRED &&
      (!this.cfg.PAYMASTER_ENABLED ||
        !this.paymasterService.paymasterClient ||
        !this.bundlerService.bundlerClient)
    ) {
      const msg = "Paymaster/Bundler required (PAYMASTER_REQUIRED=true) but not configured or disabled";
      this.repos.infra.updateUserOp(input.opKey, {
        executionStatus: "FAILED",
        sponsorshipStatus: "REJECTED",
        revertReason: msg,
      });
      this.repos.infra.recordPaymasterOperation({
        opKey: input.opKey,
        chainId: this.cfg.BASE_CHAIN_ID,
        smartAccount: this.accountHandle.smartAccountAddress,
        targetContract: input.targetContract,
        functionSelector: selector,
        policyAllowed: true,
        policyReason: policy.reason,
        sponsorshipRequested: true,
        sponsorshipGranted: false,
        errorMessage: msg,
      });
      return {
        opKey: input.opKey,
        executed: false,
        dryRun: false,
        status: "REJECTED",
        reason: msg,
      };
    }

    if (!this.accountHandle.canSign || !this.accountHandle.smartAccount) {
      const msg = "Keeper Smart Account signer not available";
      this.repos.infra.updateUserOp(input.opKey, {
        executionStatus: "FAILED",
        revertReason: msg,
      });
      return { opKey: input.opKey, executed: false, dryRun: false, status: "FAILED", reason: msg };
    }

    const bundlerUrl = this.cfg.CDP_BUNDLER_URL || this.cfg.CDP_PAYMASTER_URL;
    try {
      const createSaClient = createSmartAccountClient as unknown as (params: {
        account: unknown;
        chain: unknown;
        bundlerTransport: unknown;
        paymaster?: unknown;
      }) => {
        sendUserOperation: (args: {
          calls: Array<{ to: Address; data: Hex; value: bigint }>;
        }) => Promise<Hex>;
        waitForUserOperationReceipt: (args: { hash: Hex }) => Promise<{
          receipt: { transactionHash: Hex };
          actualGasUsed: bigint;
          actualGasCost: bigint;
          success: boolean;
          reason?: string;
          logs: Array<{ address: Address; data: Hex; topics: [Hex, ...Hex[]] }>;
        }>;
      };

      const smartAccountClient = createSaClient({
        account: this.accountHandle.smartAccount,
        chain: this.publicClient.chain,
        bundlerTransport: http(bundlerUrl, { timeout: 20_000 }),
        paymaster: this.paymasterService.paymasterClient ?? undefined,
      });

      const nonce = await this.accountHandle.smartAccount.getNonce();
      const userOpHash = await smartAccountClient.sendUserOperation({
        calls: [{ to: input.targetContract, data: calldata, value: 0n }],
      });

      this.repos.infra.updateUserOp(input.opKey, {
        userOpHash,
        nonce: nonce.toString(),
        sponsorshipStatus: "SPONSORED",
        executionStatus: "SUBMITTED",
      });

      // Wait for authoritative on-chain UserOperation receipt
      const receipt = await smartAccountClient.waitForUserOperationReceipt({ hash: userOpHash });
      const txHash = receipt.receipt.transactionHash;
      const gasUsed = receipt.actualGasUsed.toString();
      const actualGasCostWei = receipt.actualGasCost.toString();

      if (!receipt.success) {
        const revertMsg = receipt.reason ?? "UserOperation reverted on-chain";
        this.repos.infra.updateUserOp(input.opKey, {
          txHash,
          executionStatus: "REVERTED",
          gasUsed,
          actualGasCostWei,
          revertReason: revertMsg,
        });
        this.repos.infra.recordPaymasterOperation({
          opKey: input.opKey,
          chainId: this.cfg.BASE_CHAIN_ID,
          smartAccount: this.accountHandle.smartAccountAddress,
          targetContract: input.targetContract,
          functionSelector: selector,
          policyAllowed: true,
          policyReason: policy.reason,
          sponsorshipRequested: true,
          sponsorshipGranted: true,
          actualGasCostWei,
          userOpHash,
          txHash,
          errorMessage: revertMsg,
        });
        this.bus.broadcast("paymaster:operation", {
          opKey: input.opKey,
          userOpHash,
          txHash,
          status: "REVERTED",
          revertReason: revertMsg,
        });
        return {
          opKey: input.opKey,
          executed: false,
          dryRun: false,
          status: "REVERTED",
          userOpHash,
          txHash,
          gasUsed,
          actualGasCostWei,
          reason: revertMsg,
        };
      }

      // Decode emitted logs from the target contract for immediate verification
      const decodedEvents: string[] = [];
      for (const log of receipt.logs) {
        if (log.address.toLowerCase() === input.targetContract.toLowerCase()) {
          try {
            const topics = (log as unknown as { topics: [Hex, ...Hex[]] }).topics;
            const dec = decodeEventLog({ abi, data: log.data, topics, strict: false });
            if (dec.eventName) decodedEvents.push(String(dec.eventName));
          } catch {
            // ignore non-matching logs
          }
        }
      }

      this.repos.infra.updateUserOp(input.opKey, {
        txHash,
        executionStatus: "SUCCESS",
        gasUsed,
        actualGasCostWei,
      });
      this.repos.infra.recordPaymasterOperation({
        opKey: input.opKey,
        chainId: this.cfg.BASE_CHAIN_ID,
        smartAccount: this.accountHandle.smartAccountAddress,
        targetContract: input.targetContract,
        functionSelector: selector,
        policyAllowed: true,
        policyReason: policy.reason,
        sponsorshipRequested: true,
        sponsorshipGranted: true,
        actualGasCostWei,
        userOpHash,
        txHash,
      });
      this.bus.broadcast("paymaster:operation", {
        opKey: input.opKey,
        userOpHash,
        txHash,
        status: "SUCCESS",
        gasUsed,
        actualGasCostWei,
        decodedEvents,
      });

      return {
        opKey: input.opKey,
        executed: true,
        dryRun: false,
        status: "SUCCESS",
        userOpHash,
        txHash,
        gasUsed,
        actualGasCostWei,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.repos.infra.updateUserOp(input.opKey, {
        executionStatus: "FAILED",
        sponsorshipStatus: "REJECTED",
        revertReason: msg,
      });
      this.repos.infra.recordPaymasterOperation({
        opKey: input.opKey,
        chainId: this.cfg.BASE_CHAIN_ID,
        smartAccount: this.accountHandle.smartAccountAddress,
        targetContract: input.targetContract,
        functionSelector: selector,
        policyAllowed: true,
        policyReason: policy.reason,
        sponsorshipRequested: true,
        sponsorshipGranted: false,
        errorMessage: msg,
      });
      this.logger.error({ opKey: input.opKey, err: msg }, "Sponsored UserOperation failed");
      return {
        opKey: input.opKey,
        executed: false,
        dryRun: false,
        status: "FAILED",
        reason: msg,
      };
    }
  }

  getStatus() {
    const stats = this.repos.infra.getPaymasterStats();
    return {
      smartAccount: {
        address: this.accountHandle.smartAccountAddress,
        signerAddress: this.accountHandle.signerAddress,
        entryPointAddress: this.accountHandle.entryPointAddress,
        entryPointVersion: this.accountHandle.entryPointVersion,
        isDeployed: this.accountHandle.isDeployed,
        canSign: this.accountHandle.canSign,
      },
      paymaster: this.paymasterService.getStatus(),
      bundler: this.bundlerService.getStatus(),
      policyAllowlist: this.policyEngine.getAllowlist(),
      stats,
    };
  }
}
