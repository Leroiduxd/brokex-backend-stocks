import {
  createWalletClient,
  encodeFunctionData,
  formatEther,
  http,
  parseAbi,
  serializeTransaction,
  zeroAddress,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { base } from "viem/chains";
import { ABIS } from "../blockchain/abis/index.js";
import { readAbiContract, simulateAbiContract } from "../blockchain/contracts/index.js";
import type { DiscoveredProtocol } from "../blockchain/discovery/index.js";
import type { AppConfig } from "../config/index.js";
import type { Repositories } from "../database/repositories/index.js";
import type { Logger } from "../utils/logger.js";
import type { RealtimeEventBus } from "../websocket/index.js";
import { assertKeeperNotOwnerOrTreasury, KeeperAllowlistPolicy } from "./policy.js";
import type {
  KeeperExecutionResult,
  KeeperOperationInput,
  KeeperStatusSnapshot,
  KeeperTransactionExecutor,
} from "./types.js";

const BASE_GAS_PRICE_ORACLE_ADDRESS = "0x420000000000000000000000000000000000000F" as Address;
const GAS_PRICE_ORACLE_ABI = parseAbi(["function getL1Fee(bytes _data) view returns (uint256)"]);

export class DirectTransactionExecutor implements KeeperTransactionExecutor {
  readonly mode = "DIRECT" as const;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly policy: KeeperAllowlistPolicy;
  private readonly account: PrivateKeyAccount | null;
  private readonly walletClient: WalletClient | null;
  private readonly eoaAddress: Address | null;
  private lastBlockingReason: string | null = null;
  private onOperationExecuted?: () => Promise<void> | void;

  constructor(
    private readonly publicClient: PublicClient,
    private readonly cfg: AppConfig,
    private readonly protocol: DiscoveredProtocol,
    private readonly repos: Repositories,
    private readonly bus: RealtimeEventBus,
    private readonly logger: Logger
  ) {
    this.eoaAddress = assertKeeperNotOwnerOrTreasury(cfg, protocol);
    this.policy = new KeeperAllowlistPolicy(cfg, protocol);

    const pk = cfg.KEEPER_SIGNER_PRIVATE_KEY.trim();
    if (pk) {
      const normalizedPk = (pk.startsWith("0x") ? pk : `0x${pk}`) as Hex;
      this.account = privateKeyToAccount(normalizedPk);
      this.walletClient = createWalletClient({
        account: this.account,
        chain: this.publicClient.chain ?? base,
        transport: http(cfg.BASE_RPC_URL, { timeout: 20_000 }),
      });
    } else {
      this.account = null;
      this.walletClient = null;
    }
  }

  static async create(params: {
    publicClient: PublicClient;
    cfg: AppConfig;
    protocol: DiscoveredProtocol;
    repos: Repositories;
    bus: RealtimeEventBus;
    logger: Logger;
  }): Promise<DirectTransactionExecutor> {
    const executor = new DirectTransactionExecutor(
      params.publicClient,
      params.cfg,
      params.protocol,
      params.repos,
      params.bus,
      params.logger
    );
    await executor.reconcilePendingTransactions().catch((err) => {
      params.logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        "Initial direct pending tx reconciliation failed"
      );
    });
    params.logger.info(
      {
        mode: "DIRECT",
        keeperEoaAddress: executor.getKeeperEoaAddress(),
        canSign: Boolean(executor.account),
        dryRun: params.cfg.BOT_DRY_RUN || !params.cfg.BOT_EXECUTION_ENABLED,
      },
      "DirectTransactionExecutor initialized (Coinbase Paymaster/Bundler not required)"
    );
    return executor;
  }

  setOnOperationExecuted(cb: () => Promise<void> | void) {
    this.onOperationExecuted = cb;
  }

  getExecutionAccountAddress(): Address {
    return this.eoaAddress ?? zeroAddress;
  }

  getKeeperEoaAddress(): Address | null {
    return this.eoaAddress;
  }

  getPaymasterCompatStatus(): Record<string, unknown> {
    return {
      active: false,
      applicable: false,
      executionMode: "DIRECT",
      message: "Paymaster is inactive in DIRECT keeper execution mode",
      smartAccount: null,
      paymaster: { enabled: false, healthy: true, applicable: false, mode: "DIRECT" },
      bundler: { configured: false, healthy: true, applicable: false, mode: "DIRECT" },
      policyAllowlist: this.policy.getAllowlist(),
      stats: this.repos.infra.getPaymasterStats(),
    };
  }

  executeOperation(input: KeeperOperationInput): Promise<KeeperExecutionResult> {
    const run = this.queue.then(() => this._executeInternal(input));
    this.queue = run.catch((): void => undefined);
    return run;
  }

  /**
   * Reconciles any previously SUBMITTED direct transactions in SQLite so restarts never cause
   * duplicate submissions or stale nonces.
   */
  async reconcilePendingTransactions(): Promise<void> {
    const pendingRows = this.repos.infra.getPendingDirectTxs(this.cfg.BASE_CHAIN_ID);
    const now = Math.floor(Date.now() / 1000);
    for (const row of pendingRows) {
      if (!row.tx_hash) {
        this.repos.infra.updateKeeperTx(row.op_key, {
          status: "DROPPED",
          errorReason: "Missing txHash for previously pending direct transaction",
        });
        continue;
      }
      const hash = row.tx_hash as Hex;
      try {
        const receipt = await this.publicClient.getTransactionReceipt({ hash });
        const receiptAny = receipt as unknown as { l1Fee?: bigint; effectiveGasPrice?: bigint };
        const effectiveGasPrice = receiptAny.effectiveGasPrice ?? receipt.effectiveGasPrice ?? 0n;
        const l1FeeWei = typeof receiptAny.l1Fee === "bigint" ? receiptAny.l1Fee : 0n;
        const actualGasCostWei = receipt.gasUsed * effectiveGasPrice + l1FeeWei;

        if (receipt.status === "success") {
          this.repos.infra.updateKeeperTx(row.op_key, {
            status: "SUCCESS",
            l2GasUsed: receipt.gasUsed.toString(),
            effectiveGasPriceWei: effectiveGasPrice.toString(),
            l1FeeWei: l1FeeWei.toString(),
            actualGasCostWei: actualGasCostWei.toString(),
            blockNumber: Number(receipt.blockNumber),
          });
          this.repos.infra.addDailyGasSpent("DIRECT", actualGasCostWei);
        } else {
          this.repos.infra.updateKeeperTx(row.op_key, {
            status: "REVERTED",
            l2GasUsed: receipt.gasUsed.toString(),
            effectiveGasPriceWei: effectiveGasPrice.toString(),
            l1FeeWei: l1FeeWei.toString(),
            actualGasCostWei: actualGasCostWei.toString(),
            blockNumber: Number(receipt.blockNumber),
            errorReason: "Transaction reverted on-chain",
          });
          this.repos.infra.addDailyGasSpent("DIRECT", actualGasCostWei);
        }
      } catch {
        // Still pending or dropped: check mempool visibility
        try {
          await this.publicClient.getTransaction({ hash });
          // Still known in mempool; keep SUBMITTED
        } catch {
          // Not in mempool and no receipt: mark DROPPED only if older than tx timeout * 2
          const ageSec = now - row.updated_at;
          if (ageSec * 1000 >= this.cfg.KEEPER_TX_TIMEOUT_MS * 2) {
            this.repos.infra.updateKeeperTx(row.op_key, {
              status: "DROPPED",
              errorReason: "Transaction not found in mempool or receipts after timeout",
            });
          }
        }
      }
    }
  }

  private async estimateL1FeeWei(params: {
    to: Address;
    data: Hex;
    nonce: number;
    gas: bigint;
    maxFeePerGas: bigint;
    maxPriorityFeePerGas: bigint;
  }): Promise<bigint> {
    try {
      const unsignedSerialized = serializeTransaction({
        chainId: this.cfg.BASE_CHAIN_ID,
        type: "eip1559",
        to: params.to,
        data: params.data,
        value: 0n,
        nonce: params.nonce,
        gas: params.gas,
        maxFeePerGas: params.maxFeePerGas,
        maxPriorityFeePerGas: params.maxPriorityFeePerGas,
      });
      const l1Fee = await readAbiContract<bigint>(this.publicClient, {
        address: BASE_GAS_PRICE_ORACLE_ADDRESS,
        abi: GAS_PRICE_ORACLE_ABI,
        functionName: "getL1Fee",
        args: [unsignedSerialized],
      });
      return l1Fee;
    } catch {
      return 0n;
    }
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
    const execAddr = this.getExecutionAccountAddress();

    // 1. Verify chain ID matches configured Base chain (8453)
    const liveChainId = await this.publicClient.getChainId().catch(() => this.cfg.BASE_CHAIN_ID);
    if (liveChainId !== this.cfg.BASE_CHAIN_ID) {
      const reason = `Chain ID mismatch: expected ${this.cfg.BASE_CHAIN_ID}, got ${liveChainId}`;
      this.lastBlockingReason = reason;
      return {
        opKey: input.opKey,
        mode: "DIRECT",
        executed: false,
        dryRun: isDryRun,
        status: "REJECTED",
        reason,
      };
    }

    // 2. Verify target contract and function selector are on strict Keeper allowlist
    const policyEval = this.policy.evaluate({
      chainId: liveChainId,
      targetContract: input.targetContract,
      calldata,
    });
    if (!policyEval.allowed) {
      return {
        opKey: input.opKey,
        mode: "DIRECT",
        executed: false,
        dryRun: isDryRun,
        status: "REJECTED",
        reason: policyEval.reason,
      };
    }

    // 3. Reconcile any previously submitted direct txs before checking lock/nonce
    await this.reconcilePendingTransactions();

    // 4. Acquire persistent idempotency lock in SQLite
    const locked = this.repos.infra.acquireKeeperTxLock({
      opKey: input.opKey,
      chainId: this.cfg.BASE_CHAIN_ID,
      executionMode: "DIRECT",
      signerAddress: execAddr,
      smartAccount: null,
      targetContract: input.targetContract,
      functionSelector: selector,
      functionName: `${input.abiName}.${input.functionName}`,
      calldataHex: calldata,
      dryRun: isDryRun,
    });

    if (!locked) {
      return {
        opKey: input.opKey,
        mode: "DIRECT",
        executed: false,
        dryRun: isDryRun,
        status: "SKIPPED_LOCKED",
        reason: "Operation already pending, submitted, or completed",
      };
    }

    // 5. Simulate contract call from Keeper EOA address to verify operation remains necessary
    try {
      await simulateAbiContract(this.publicClient, {
        address: input.targetContract,
        abi,
        functionName: input.functionName,
        args: input.args as unknown[],
        account: execAddr,
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.repos.infra.updateKeeperTx(input.opKey, {
        status: "FAILED",
        errorReason: `Simulation reverted: ${reason}`,
      });
      return {
        opKey: input.opKey,
        mode: "DIRECT",
        executed: false,
        dryRun: isDryRun,
        status: "SIMULATION_FAILED",
        reason,
      };
    }

    // 6. Estimate gas + fees + Base L1 data fee
    let estimatedGas = 250_000n;
    try {
      estimatedGas = await this.publicClient.estimateContractGas({
        address: input.targetContract,
        abi,
        functionName: input.functionName,
        args: input.args as unknown[],
        account: execAddr,
      });
    } catch {
      // Fallback to conservative default if estimateContractGas unavailable
    }
    const gasLimit = (estimatedGas * 120n) / 100n;

    let maxFeePerGas = 0n;
    let maxPriorityFeePerGas = 0n;
    try {
      const fees = await this.publicClient.estimateFeesPerGas();
      maxFeePerGas = fees.maxFeePerGas ?? (await this.publicClient.getGasPrice());
      maxPriorityFeePerGas = fees.maxPriorityFeePerGas ?? 1_000_000n;
    } catch {
      maxFeePerGas = await this.publicClient.getGasPrice().catch(() => 10_000_000n);
      maxPriorityFeePerGas = 1_000_000n;
    }
    if (maxFeePerGas <= 0n) {
      maxFeePerGas = 1_000_000n;
    }

    const pendingNonceOnChain = this.eoaAddress
      ? BigInt(
          await this.publicClient
            .getTransactionCount({ address: this.eoaAddress, blockTag: "pending" })
            .catch(() => 0)
        )
      : 0n;

    const l1FeeWei = await this.estimateL1FeeWei({
      to: input.targetContract,
      data: calldata,
      nonce: Number(pendingNonceOnChain),
      gas: gasLimit,
      maxFeePerGas,
      maxPriorityFeePerGas,
    });

    const estimatedMaxCostWei = gasLimit * maxFeePerGas + l1FeeWei;

    this.repos.infra.updateKeeperTx(input.opKey, {
      estimatedGas: gasLimit.toString(),
      estimatedMaxCostWei: estimatedMaxCostWei.toString(),
      l1FeeWei: l1FeeWei.toString(),
    });

    // 7. Dry-run safeguard (never broadcasts)
    if (isDryRun) {
      this.repos.infra.updateKeeperTx(input.opKey, {
        status: "DRY_RUN",
        errorReason: null,
      });
      await this.broadcastStatus();
      return {
        opKey: input.opKey,
        mode: "DIRECT",
        executed: false,
        dryRun: true,
        status: "DRY_RUN",
        gasUsed: gasLimit.toString(),
        l1FeeWei: l1FeeWei.toString(),
        estimatedMaxCostWei: estimatedMaxCostWei.toString(),
        reason: "Simulated & gas-estimated successfully; skipped broadcast because BOT_DRY_RUN=true or BOT_EXECUTION_ENABLED=false",
      };
    }

    // 8. Verify signing availability
    if (!this.account || !this.walletClient || !this.eoaAddress) {
      const reason = "KEEPER_SIGNER_PRIVATE_KEY not configured; cannot sign DIRECT transactions";
      this.lastBlockingReason = reason;
      this.repos.infra.updateKeeperTx(input.opKey, { status: "REJECTED", errorReason: reason });
      await this.broadcastStatus();
      return {
        opKey: input.opKey,
        mode: "DIRECT",
        executed: false,
        dryRun: false,
        status: "REJECTED",
        reason,
      };
    }

    // 9. Verify ETH balance & gas spending limits
    const ethBalanceWei = await this.publicClient.getBalance({ address: this.eoaAddress });
    if (ethBalanceWei < this.cfg.keeperMinEthBalanceWei || ethBalanceWei < estimatedMaxCostWei) {
      const reason = `Insufficient Keeper EOA ETH balance (${formatEther(ethBalanceWei)} ETH < required ${formatEther(
        estimatedMaxCostWei > this.cfg.keeperMinEthBalanceWei
          ? estimatedMaxCostWei
          : this.cfg.keeperMinEthBalanceWei
      )} ETH)`;
      this.lastBlockingReason = reason;
      this.repos.infra.updateKeeperTx(input.opKey, { status: "REJECTED", errorReason: reason });
      await this.broadcastStatus();
      return {
        opKey: input.opKey,
        mode: "DIRECT",
        executed: false,
        dryRun: false,
        status: "REJECTED",
        estimatedMaxCostWei: estimatedMaxCostWei.toString(),
        reason,
      };
    }

    if (estimatedMaxCostWei > this.cfg.keeperMaxTxCostWei) {
      const reason = `Estimated max tx cost (${formatEther(estimatedMaxCostWei)} ETH) exceeds KEEPER_MAX_TX_COST_ETH (${formatEther(this.cfg.keeperMaxTxCostWei)} ETH)`;
      this.lastBlockingReason = reason;
      this.repos.infra.updateKeeperTx(input.opKey, { status: "REJECTED", errorReason: reason });
      await this.broadcastStatus();
      return {
        opKey: input.opKey,
        mode: "DIRECT",
        executed: false,
        dryRun: false,
        status: "REJECTED",
        estimatedMaxCostWei: estimatedMaxCostWei.toString(),
        reason,
      };
    }

    const dailySpentWei = this.repos.infra.getDailyGasSpentWei("DIRECT");
    if (dailySpentWei + estimatedMaxCostWei > this.cfg.keeperMaxDailyGasWei) {
      const reason = `Daily gas budget exceeded (${formatEther(dailySpentWei)} + ${formatEther(estimatedMaxCostWei)} > ${formatEther(this.cfg.keeperMaxDailyGasWei)} ETH)`;
      this.lastBlockingReason = reason;
      this.repos.infra.updateKeeperTx(input.opKey, { status: "REJECTED", errorReason: reason });
      await this.broadcastStatus();
      return {
        opKey: input.opKey,
        mode: "DIRECT",
        executed: false,
        dryRun: false,
        status: "REJECTED",
        estimatedMaxCostWei: estimatedMaxCostWei.toString(),
        reason,
      };
    }

    // Clear blocking reason once pre-flight passes
    this.lastBlockingReason = null;

    // 10. Reliable serialized nonce allocation
    const maxTrackedNonce = this.repos.infra.getMaxSubmittedDirectNonce(
      this.cfg.BASE_CHAIN_ID,
      this.eoaAddress
    );
    const nextNonce =
      maxTrackedNonce !== null && maxTrackedNonce + 1n > pendingNonceOnChain
        ? maxTrackedNonce + 1n
        : pendingNonceOnChain;

    let txHash: Hex;
    try {
      txHash = await this.walletClient.sendTransaction({
        account: this.account,
        chain: this.publicClient.chain ?? base,
        to: input.targetContract,
        data: calldata,
        value: 0n,
        nonce: Number(nextNonce),
        gas: gasLimit,
        maxFeePerGas,
        maxPriorityFeePerGas,
      } as unknown as Parameters<WalletClient["sendTransaction"]>[0]);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.repos.infra.updateKeeperTx(input.opKey, {
        status: "FAILED",
        errorReason: `Transaction submission failed: ${reason}`,
      });
      await this.broadcastStatus();
      return {
        opKey: input.opKey,
        mode: "DIRECT",
        executed: false,
        dryRun: false,
        status: "FAILED",
        reason,
      };
    }

    // Persist SUBMITTED + txHash + nonce BEFORE waiting for receipt
    this.repos.infra.updateKeeperTx(input.opKey, {
      txHash,
      nonce: nextNonce.toString(),
      status: "SUBMITTED",
    });

    // 11. Wait for transaction receipt with timeout
    try {
      const receipt = await this.publicClient.waitForTransactionReceipt({
        hash: txHash,
        timeout: this.cfg.KEEPER_TX_TIMEOUT_MS,
      });

      const receiptAny = receipt as unknown as { l1Fee?: bigint; effectiveGasPrice?: bigint };
      const effectiveGasPrice = receiptAny.effectiveGasPrice ?? receipt.effectiveGasPrice ?? maxFeePerGas;
      const actualL1Fee = typeof receiptAny.l1Fee === "bigint" ? receiptAny.l1Fee : l1FeeWei;
      const actualGasCostWei = receipt.gasUsed * effectiveGasPrice + actualL1Fee;

      this.repos.infra.addDailyGasSpent("DIRECT", actualGasCostWei);

      if (receipt.status !== "success") {
        const reason = "Direct transaction reverted on-chain";
        this.repos.infra.updateKeeperTx(input.opKey, {
          status: "REVERTED",
          l2GasUsed: receipt.gasUsed.toString(),
          effectiveGasPriceWei: effectiveGasPrice.toString(),
          l1FeeWei: actualL1Fee.toString(),
          actualGasCostWei: actualGasCostWei.toString(),
          blockNumber: Number(receipt.blockNumber),
          errorReason: reason,
        });
        await this.broadcastStatus();
        return {
          opKey: input.opKey,
          mode: "DIRECT",
          executed: false,
          dryRun: false,
          status: "REVERTED",
          txHash,
          nonce: nextNonce.toString(),
          blockNumber: Number(receipt.blockNumber),
          gasUsed: receipt.gasUsed.toString(),
          l1FeeWei: actualL1Fee.toString(),
          actualGasCostWei: actualGasCostWei.toString(),
          reason,
        };
      }

      this.repos.infra.updateKeeperTx(input.opKey, {
        status: "SUCCESS",
        l2GasUsed: receipt.gasUsed.toString(),
        effectiveGasPriceWei: effectiveGasPrice.toString(),
        l1FeeWei: actualL1Fee.toString(),
        actualGasCostWei: actualGasCostWei.toString(),
        blockNumber: Number(receipt.blockNumber),
      });

      // 12. Refresh indexed protocol state immediately after confirmation
      if (this.onOperationExecuted) {
        await Promise.resolve(this.onOperationExecuted()).catch((err) => {
          this.logger.warn(
            { err: err instanceof Error ? err.message : String(err) },
            "Post-tx state refresh failed"
          );
        });
      }

      await this.broadcastStatus();
      return {
        opKey: input.opKey,
        mode: "DIRECT",
        executed: true,
        dryRun: false,
        status: "SUCCESS",
        txHash,
        nonce: nextNonce.toString(),
        blockNumber: Number(receipt.blockNumber),
        gasUsed: receipt.gasUsed.toString(),
        l1FeeWei: actualL1Fee.toString(),
        estimatedMaxCostWei: estimatedMaxCostWei.toString(),
        actualGasCostWei: actualGasCostWei.toString(),
      };
    } catch (err) {
      // Receipt timeout or RPC failure after broadcast: keep status SUBMITTED so we never blindly duplicate
      const reason = err instanceof Error ? err.message : String(err);
      this.logger.warn({ opKey: input.opKey, txHash, err: reason }, "Waiting for direct tx receipt timed out or errored; keeping SUBMITTED");
      await this.broadcastStatus();
      return {
        opKey: input.opKey,
        mode: "DIRECT",
        executed: false,
        dryRun: false,
        status: "FAILED",
        txHash,
        nonce: nextNonce.toString(),
        reason: `Submitted (${txHash}), confirmation pending: ${reason}`,
      };
    }
  }

  private async broadcastStatus() {
    try {
      const status = await this.getStatus();
      this.bus.broadcast("keeper:status", status);
    } catch {
      // ignore broadcast errors
    }
  }

  async getStatus(): Promise<KeeperStatusSnapshot> {
    const [ethBalanceWei, gasPriceWei] = await Promise.all([
      this.eoaAddress
        ? this.publicClient.getBalance({ address: this.eoaAddress }).catch(() => 0n)
        : Promise.resolve(0n),
      this.publicClient.getGasPrice().catch((): null => null),
    ]);

    const dailySpentWei = this.repos.infra.getDailyGasSpentWei("DIRECT");
    const remainingDailyGasBudgetWei =
      this.cfg.keeperMaxDailyGasWei > dailySpentWei
        ? this.cfg.keeperMaxDailyGasWei - dailySpentWei
        : 0n;

    const txStats = this.repos.infra.getKeeperTransactionStats("DIRECT");
    const ethBalanceTooLow = ethBalanceWei < this.cfg.keeperMinEthBalanceWei;
    const ethBalanceWarning = ethBalanceWei < this.cfg.keeperLowEthBalanceWarningWei;
    const isDryRun = this.cfg.BOT_DRY_RUN || !this.cfg.BOT_EXECUTION_ENABLED;

    let blockingReason: string | null = this.lastBlockingReason;
    if (!isDryRun) {
      if (!this.account) {
        blockingReason = "KEEPER_SIGNER_PRIVATE_KEY is not configured";
      } else if (ethBalanceTooLow) {
        blockingReason = `Keeper EOA ETH balance (${formatEther(ethBalanceWei)} ETH) is below KEEPER_MIN_ETH_BALANCE (${formatEther(this.cfg.keeperMinEthBalanceWei)} ETH)`;
      } else if (dailySpentWei >= this.cfg.keeperMaxDailyGasWei) {
        blockingReason = `Daily gas limit reached (${formatEther(dailySpentWei)} / ${formatEther(this.cfg.keeperMaxDailyGasWei)} ETH)`;
      } else {
        blockingReason = null;
      }
    }

    return {
      executionMode: "DIRECT",
      keeperEoaAddress: this.eoaAddress,
      smartAccountAddress: this.cfg.KEEPER_SMART_ACCOUNT_ADDRESS,
      ethBalanceWei: ethBalanceWei.toString(),
      ethBalanceFormatted: formatEther(ethBalanceWei),
      ethBalanceWarning,
      ethBalanceTooLow,
      canSign: Boolean(this.account),
      executionEnabled: this.cfg.BOT_EXECUTION_ENABLED,
      dryRun: isDryRun,
      currentGasPriceWei: gasPriceWei !== null ? gasPriceWei.toString() : null,
      dailyGasSpentWei: dailySpentWei.toString(),
      dailyGasBudgetWei: this.cfg.keeperMaxDailyGasWei.toString(),
      remainingDailyGasBudgetWei: remainingDailyGasBudgetWei.toString(),
      maxTxCostWei: this.cfg.keeperMaxTxCostWei.toString(),
      minEthBalanceWei: this.cfg.keeperMinEthBalanceWei.toString(),
      lowEthBalanceWarningWei: this.cfg.keeperLowEthBalanceWarningWei.toString(),
      successfulTransactions: txStats.successfulTransactions,
      failedTransactions: txStats.failedTransactions,
      pendingTransactions: txStats.pendingTransactions,
      dryRunTransactions: txStats.dryRunTransactions,
      lastSuccessfulOrderExecution: txStats.lastSuccessfulOrderExecution,
      lastSuccessfulLiquidation: txStats.lastSuccessfulLiquidation,
      lastSuccessfulFifoProcessing: txStats.lastSuccessfulFifoProcessing,
      blockingReason,
      paymaster: {
        active: false,
        applicable: false,
        mode: "DIRECT",
        reason: "Paymaster and Bundler are inactive in DIRECT execution mode",
      },
    };
  }
}
