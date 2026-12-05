import { encodeFunctionData, formatEther, type Abi, type Address, type Hex, type PublicClient } from "viem";
import { ABIS } from "../blockchain/abis/index.js";
import type { DiscoveredProtocol } from "../blockchain/discovery/index.js";
import type { AppConfig } from "../config/index.js";
import type { Repositories } from "../database/repositories/index.js";
import { SponsoredTransactionManager } from "../paymaster/index.js";
import type { Logger } from "../utils/logger.js";
import type { RealtimeEventBus } from "../websocket/index.js";
import type {
  KeeperExecutionResult,
  KeeperOperationInput,
  KeeperStatusSnapshot,
  KeeperTransactionExecutor,
} from "./types.js";

export class PaymasterTransactionExecutor implements KeeperTransactionExecutor {
  readonly mode = "PAYMASTER" as const;
  private lastBlockingReason: string | null = null;
  private onOperationExecuted?: () => Promise<void> | void;

  constructor(
    private readonly publicClient: PublicClient,
    private readonly cfg: AppConfig,
    private readonly repos: Repositories,
    private readonly bus: RealtimeEventBus,
    public readonly sponsoredManager: SponsoredTransactionManager
  ) {}

  static async create(params: {
    publicClient: PublicClient;
    cfg: AppConfig;
    protocol: DiscoveredProtocol;
    repos: Repositories;
    bus: RealtimeEventBus;
    logger: Logger;
  }): Promise<PaymasterTransactionExecutor> {
    const sponsoredManager = await SponsoredTransactionManager.create(params);
    return new PaymasterTransactionExecutor(
      params.publicClient,
      params.cfg,
      params.repos,
      params.bus,
      sponsoredManager
    );
  }

  setOnOperationExecuted(cb: () => Promise<void> | void) {
    this.onOperationExecuted = cb;
  }

  getExecutionAccountAddress(): Address {
    return this.sponsoredManager.accountHandle.smartAccountAddress;
  }

  getKeeperEoaAddress(): Address | null {
    return this.sponsoredManager.accountHandle.signerAddress;
  }

  getPaymasterCompatStatus(): Record<string, unknown> {
    return {
      active: true,
      applicable: true,
      executionMode: "PAYMASTER",
      ...this.sponsoredManager.getStatus(),
    };
  }

  async executeOperation(input: KeeperOperationInput): Promise<KeeperExecutionResult> {
    const abi = ABIS[input.abiName] as Abi;
    const calldata = encodeFunctionData({
      abi,
      functionName: input.functionName,
      args: input.args as unknown[],
    });
    const selector = calldata.slice(0, 10) as Hex;
    const isDryRun = this.cfg.BOT_DRY_RUN || !this.cfg.BOT_EXECUTION_ENABLED;

    const locked = this.repos.infra.acquireKeeperTxLock({
      opKey: input.opKey,
      chainId: this.cfg.BASE_CHAIN_ID,
      executionMode: "PAYMASTER",
      signerAddress: this.sponsoredManager.accountHandle.signerAddress ?? this.getExecutionAccountAddress(),
      smartAccount: this.sponsoredManager.accountHandle.smartAccountAddress,
      targetContract: input.targetContract,
      functionSelector: selector,
      functionName: `${input.abiName}.${input.functionName}`,
      calldataHex: calldata,
      dryRun: isDryRun,
    });

    if (!locked) {
      return {
        opKey: input.opKey,
        mode: "PAYMASTER",
        executed: false,
        dryRun: isDryRun,
        status: "SKIPPED_LOCKED",
        reason: "Operation already pending, submitted, or completed",
      };
    }

    const res = await this.sponsoredManager.executeSponsoredOperation(input);

    const mappedStatus = res.status === "SIMULATION_FAILED" ? "FAILED" : res.status;
    if (mappedStatus !== "SKIPPED_LOCKED") {
      this.repos.infra.updateKeeperTx(input.opKey, {
        userOpHash: res.userOpHash ?? null,
        txHash: res.txHash ?? null,
        status: mappedStatus,
        l2GasUsed: res.gasUsed ?? null,
        actualGasCostWei: res.actualGasCostWei ?? null,
        errorReason: res.reason ?? null,
      });
    }

    if (res.actualGasCostWei) {
      this.repos.infra.addDailyGasSpent("PAYMASTER", BigInt(res.actualGasCostWei));
    }

    if (res.status === "REJECTED" || res.status === "FAILED") {
      this.lastBlockingReason = res.reason ?? "Paymaster sponsorship or UserOperation failed";
    } else if (res.executed) {
      this.lastBlockingReason = null;
      if (this.onOperationExecuted) {
        await Promise.resolve(this.onOperationExecuted()).catch((): void => undefined);
      }
    }

    try {
      const status = await this.getStatus();
      this.bus.broadcast("keeper:status", status);
    } catch {
      // ignore broadcast errors
    }

    return {
      ...res,
      mode: "PAYMASTER",
    };
  }

  async getStatus(): Promise<KeeperStatusSnapshot> {
    const pm = this.sponsoredManager.getStatus();
    const eoa = this.getKeeperEoaAddress();
    const [ethBalanceWei, gasPriceWei] = await Promise.all([
      eoa ? this.publicClient.getBalance({ address: eoa }).catch(() => 0n) : Promise.resolve(0n),
      this.publicClient.getGasPrice().catch((): null => null),
    ]);

    const dailySpentWei = BigInt(pm.stats.spentTodayWei ?? "0");
    const budgetWei = this.cfg.PAYMASTER_DAILY_BUDGET_WEI;
    const remainingBudgetWei = budgetWei > dailySpentWei ? budgetWei - dailySpentWei : 0n;
    const txStats = this.repos.infra.getKeeperTransactionStats("PAYMASTER");
    const isDryRun = this.cfg.BOT_DRY_RUN || !this.cfg.BOT_EXECUTION_ENABLED;

    let blockingReason = this.lastBlockingReason;
    if (!isDryRun) {
      if (!pm.smartAccount.canSign) {
        blockingReason = "KEEPER_SIGNER_PRIVATE_KEY is not configured";
      } else if (!pm.paymaster.healthy) {
        blockingReason =
          (pm.paymaster as { error?: string }).error ??
          "Coinbase Paymaster unavailable or credits exhausted";
      } else if (!pm.bundler.healthy) {
        blockingReason =
          (pm.bundler as { error?: string }).error ?? "Coinbase Bundler unavailable";
      }
    }

    return {
      executionMode: "PAYMASTER",
      keeperEoaAddress: eoa,
      smartAccountAddress: pm.smartAccount.address,
      ethBalanceWei: ethBalanceWei.toString(),
      ethBalanceFormatted: formatEther(ethBalanceWei),
      ethBalanceWarning: ethBalanceWei < this.cfg.keeperLowEthBalanceWarningWei,
      ethBalanceTooLow: false, // Paymaster sponsors gas; EOA ETH not required
      canSign: pm.smartAccount.canSign,
      executionEnabled: this.cfg.BOT_EXECUTION_ENABLED,
      dryRun: isDryRun,
      currentGasPriceWei: gasPriceWei !== null ? gasPriceWei.toString() : null,
      dailyGasSpentWei: dailySpentWei.toString(),
      dailyGasBudgetWei: budgetWei.toString(),
      remainingDailyGasBudgetWei: remainingBudgetWei.toString(),
      maxTxCostWei: this.cfg.keeperMaxTxCostWei.toString(),
      minEthBalanceWei: this.cfg.keeperMinEthBalanceWei.toString(),
      lowEthBalanceWarningWei: this.cfg.keeperLowEthBalanceWarningWei.toString(),
      successfulTransactions: Number(pm.stats.success_count ?? txStats.successfulTransactions),
      failedTransactions: Number(pm.stats.failed_count ?? txStats.failedTransactions),
      pendingTransactions: txStats.pendingTransactions,
      dryRunTransactions: Number(pm.stats.dry_run_count ?? txStats.dryRunTransactions),
      lastSuccessfulOrderExecution: txStats.lastSuccessfulOrderExecution,
      lastSuccessfulLiquidation: txStats.lastSuccessfulLiquidation,
      lastSuccessfulFifoProcessing: txStats.lastSuccessfulFifoProcessing,
      blockingReason,
      paymaster: {
        active: true,
        applicable: true,
        mode: "PAYMASTER",
        status: pm.paymaster,
        bundler: pm.bundler,
        smartAccount: pm.smartAccount,
      },
    };
  }
}
