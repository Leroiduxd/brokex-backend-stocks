import type { Address, PublicClient } from "viem";
import type { DiscoveredProtocol } from "../../blockchain/discovery/index.js";
import { readLongPosition, readOrderOnChain, readRiskPrice18 } from "../../blockchain/readers/index.js";
import { ABIS } from "../../blockchain/abis/index.js";
import { simulateAbiContract } from "../../blockchain/contracts/index.js";
import type { AppConfig } from "../../config/index.js";
import type { Repositories } from "../../database/repositories/index.js";
import type { SponsoredTransactionManager } from "../../paymaster/index.js";
import type { Logger } from "../../utils/logger.js";
import { isLongOrderType, orderTypeName, priceScaleFactor, sharesToUsdc } from "../../utils/math.js";
import type { RealtimeEventBus } from "../../websocket/index.js";

export interface WorkerStatusSnapshot {
  name: string;
  enabled: boolean;
  dryRun: boolean;
  running: boolean;
  lastRunAt: number | null;
  lastSuccessAt: number | null;
  lastError: string | null;
  processedCount: number;
  executedCount: number;
}

export class OrderExecutorWorker {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private ticking = false;
  private lastRunAt: number | null = null;
  private lastSuccessAt: number | null = null;
  private lastError: string | null = null;
  private processedCount = 0;
  private executedCount = 0;

  constructor(
    private readonly client: PublicClient,
    private readonly protocol: DiscoveredProtocol,
    private readonly cfg: AppConfig,
    private readonly repos: Repositories,
    private readonly txManager: SponsoredTransactionManager,
    private readonly bus: RealtimeEventBus,
    private readonly logger: Logger
  ) {}

  start() {
    if (!this.cfg.ORDER_EXECUTOR_ENABLED || this.running) return;
    this.running = true;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.cfg.ORDER_EXECUTOR_INTERVAL_MS);
    this.emitStatus();
  }

  stop() {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.emitStatus();
  }

  async tick(): Promise<void> {
    if (!this.cfg.ORDER_EXECUTOR_ENABLED || this.ticking) return;
    this.ticking = true;
    this.lastRunAt = Math.floor(Date.now() / 1000);

    try {
      const activeOrders = this.repos.trading.getOrders(this.protocol.chainId, { status: "ACTIVE" });
      const nowSec = Math.floor(Date.now() / 1000);

      for (const row of activeOrders) {
        this.processedCount++;
        const orderId = Number(row.order_id);
        const onChain = await readOrderOnChain(
          this.client,
          this.protocol.contracts.router,
          BigInt(orderId)
        );

        if (!onChain.active) {
          this.repos.trading.reconcileOrderStatus(this.protocol.chainId, orderId, false);
          continue;
        }

        // Enforce SHORT_ENABLED=false restriction
        if (!isLongOrderType(onChain.orderType) && !this.cfg.SHORT_ENABLED) {
          this.repos.infra.logBot(
            "order-executor",
            "warn",
            `Skipped SHORT order #${orderId} because SHORT_ENABLED=false`
          );
          continue;
        }
        if (isLongOrderType(onChain.orderType) && !this.cfg.LONG_ENABLED) {
          continue;
        }

        // Check expiration
        if (onChain.expiry !== 0n && BigInt(nowSec) > onChain.expiry) {
          continue;
        }

        const assetCfg = this.protocol.assets.find(
          (a) => a.address.toLowerCase() === onChain.asset.toLowerCase()
        );
        if (!assetCfg || !assetCfg.active) {
          continue;
        }

        // Pre-check close order epoch & position shares
        if (onChain.orderType !== 0 && onChain.orderType !== 1) {
          const pos = await readLongPosition(
            this.client,
            this.protocol.contracts.longManager,
            onChain.trader,
            onChain.asset
          );
          if (pos.shares === 0n || pos.positionEpoch !== onChain.positionEpoch) {
            continue;
          }
        }

        // Pre-filter against Aerodrome TWAP risk price for SL/TP orders to avoid futile Paymaster calls
        const riskPrice18 = await readRiskPrice18(
          this.client,
          this.protocol.contracts.registry,
          onChain.asset
        );
        if (onChain.orderType === 4 && riskPrice18 !== null && riskPrice18 > onChain.triggerPrice18) {
          // STOP_LOSS_LONG triggers when riskPrice18 <= triggerPrice18
          continue;
        }
        if (onChain.orderType === 5 && riskPrice18 !== null && riskPrice18 < onChain.triggerPrice18) {
          // TAKE_PROFIT_LONG triggers when riskPrice18 >= triggerPrice18
          continue;
        }

        const slippageBound = this.computeSlippageBound(onChain, assetCfg.assetDecimals);
        const deadline = BigInt(nowSec + 180);

        // Pre-simulate before acquiring lock/Paymaster to avoid caching transient condition-not-met errors
        try {
          await simulateAbiContract(this.client, {
            address: this.protocol.contracts.router,
            abi: ABIS.BrokexRouter,
            functionName: "executeOrder",
            args: [BigInt(orderId), slippageBound, deadline],
            account: this.txManager.accountHandle.smartAccountAddress,
          });
        } catch {
          // Order trigger condition not yet met on-chain
          continue;
        }

        const opKey = `executeOrder:${this.protocol.chainId}:${orderId}`;
        const result = await this.txManager.executeSponsoredOperation({
          opKey,
          targetContract: this.protocol.contracts.router,
          abiName: "BrokexRouter",
          functionName: "executeOrder",
          args: [BigInt(orderId), slippageBound, deadline],
        });

        this.repos.infra.logBot(
          "order-executor",
          result.status === "FAILED" || result.status === "REVERTED" ? "error" : "info",
          `Order #${orderId} (${orderTypeName(onChain.orderType)}) -> ${result.status}`,
          result
        );

        if (result.executed) {
          this.executedCount++;
          this.lastSuccessAt = Math.floor(Date.now() / 1000);
          this.bus.broadcast("order:executed", {
            orderId,
            txHash: result.txHash,
            userOpHash: result.userOpHash,
          });
        }
      }
      this.lastError = null;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.logger.error({ err: this.lastError }, "OrderExecutorWorker tick error");
      this.repos.infra.logBot("order-executor", "error", this.lastError);
    } finally {
      this.ticking = false;
      this.emitStatus();
    }
  }

  private computeSlippageBound(
    ord: {
      orderType: number;
      amount: bigint;
      leverageBps: number;
      triggerPrice18: bigint;
    },
    assetDecimals: number
  ): bigint {
    if (ord.orderType === 0) {
      // LIMIT_OPEN_LONG: minSharesOut with conservative 5% buffer below limit price
      const grossNotional = (ord.amount * BigInt(ord.leverageBps)) / 10_000n;
      const scale = priceScaleFactor(assetDecimals);
      const expectedShares = (grossNotional * scale) / ord.triggerPrice18;
      return (expectedShares * 9500n) / 10_000n;
    }
    if (ord.orderType === 2) {
      // LIMIT_CLOSE_LONG: minUsdcOut at triggerPrice18
      return sharesToUsdc(ord.amount, ord.triggerPrice18, assetDecimals);
    }
    // SL / TP orders compute bound from ord.maxSlippageBps inside BrokexRouter
    return 0n;
  }

  private emitStatus() {
    this.bus.broadcast("bot:status", this.getStatus());
  }

  getStatus(): WorkerStatusSnapshot {
    return {
      name: "order-executor",
      enabled: this.cfg.ORDER_EXECUTOR_ENABLED,
      dryRun: this.cfg.BOT_DRY_RUN || !this.cfg.BOT_EXECUTION_ENABLED,
      running: this.running,
      lastRunAt: this.lastRunAt,
      lastSuccessAt: this.lastSuccessAt,
      lastError: this.lastError,
      processedCount: this.processedCount,
      executedCount: this.executedCount,
    };
  }
}
