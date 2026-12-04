import type { Address, PublicClient } from "viem";
import { ABIS } from "../../blockchain/abis/index.js";
import { simulateAbiContract } from "../../blockchain/contracts/index.js";
import type { DiscoveredProtocol } from "../../blockchain/discovery/index.js";
import { readLongHealth, readLongPosition } from "../../blockchain/readers/index.js";
import type { AppConfig } from "../../config/index.js";
import type { Repositories } from "../../database/repositories/index.js";
import type { SponsoredTransactionManager } from "../../paymaster/index.js";
import type { Logger } from "../../utils/logger.js";
import type { RealtimeEventBus } from "../../websocket/index.js";
import type { WorkerStatusSnapshot } from "../order-executor/index.js";

export class LongLiquidationWorker {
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
    if (!this.cfg.LONG_LIQUIDATION_ENABLED || !this.cfg.LONG_ENABLED || this.running) return;
    this.running = true;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.cfg.LIQUIDATION_BOT_INTERVAL_MS);
    this.emitStatus();
  }

  stop() {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.emitStatus();
  }

  async tick(): Promise<void> {
    if (!this.cfg.LONG_LIQUIDATION_ENABLED || !this.cfg.LONG_ENABLED || this.ticking) return;
    this.ticking = true;
    this.lastRunAt = Math.floor(Date.now() / 1000);

    try {
      // Strictly LONG positions only (SHORT is disabled in V1)
      const openPositions = this.repos.trading.getPositions(this.protocol.chainId, {
        status: "OPEN",
        direction: "LONG",
      });
      const nowSec = Math.floor(Date.now() / 1000);

      for (const row of openPositions) {
        this.processedCount++;
        const trader = String(row.trader) as Address;
        const asset = String(row.asset) as Address;

        const assetCfg = this.protocol.assets.find(
          (a) => a.address.toLowerCase() === asset.toLowerCase()
        );
        if (!assetCfg || !assetCfg.active) continue;

        const [pos, health] = await Promise.all([
          readLongPosition(this.client, this.protocol.contracts.longManager, trader, asset),
          readLongHealth(this.client, this.protocol.contracts.longManager, trader, asset).catch((): null => null),
        ]);

        if (pos.shares === 0n) {
          this.repos.trading.reconcilePositionFromChain({
            chainId: this.protocol.chainId,
            trader,
            asset,
            direction: "LONG",
            shares: 0n,
            debtShares: 0n,
            reservedCloseShares: 0n,
            positionEpoch: Number(pos.positionEpoch),
          });
          continue;
        }

        // Contract authority ONLY (Aerodrome TWAP risk price via getLongHealth)
        if (!health || !health.liquidatable) {
          continue;
        }

        const deadline = BigInt(nowSec + 180);
        // Contract enforces protocol maxLiquidationSlippageBps against risk price via _boundLongLiqMinOut
        const minUsdcOut = 0n;

        try {
          await simulateAbiContract(this.client, {
            address: this.protocol.contracts.longManager,
            abi: ABIS.LongManager,
            functionName: "liquidateLong",
            args: [asset, trader, 0n, minUsdcOut, deadline],
            account: this.txManager.accountHandle.smartAccountAddress,
          });
        } catch {
          continue;
        }

        const opKey = `liquidateLong:${this.protocol.chainId}:${asset.toLowerCase()}:${trader.toLowerCase()}:${pos.positionEpoch}`;
        const result = await this.txManager.executeSponsoredOperation({
          opKey,
          targetContract: this.protocol.contracts.longManager,
          abiName: "LongManager",
          functionName: "liquidateLong",
          args: [asset, trader, 0n, minUsdcOut, deadline],
        });

        this.repos.infra.logBot(
          "liquidation",
          result.status === "FAILED" || result.status === "REVERTED" ? "error" : "info",
          `Liquidate LONG ${asset} trader=${trader} epoch=${pos.positionEpoch} -> ${result.status}`,
          result
        );

        if (result.executed) {
          this.executedCount++;
          this.lastSuccessAt = Math.floor(Date.now() / 1000);
          this.bus.broadcast("liquidation:new", {
            trader,
            asset,
            direction: "LONG",
            txHash: result.txHash,
            userOpHash: result.userOpHash,
          });
        }
      }
      this.lastError = null;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.logger.error({ err: this.lastError }, "LongLiquidationWorker tick error");
      this.repos.infra.logBot("liquidation", "error", this.lastError);
    } finally {
      this.ticking = false;
      this.emitStatus();
    }
  }

  private emitStatus() {
    this.bus.broadcast("bot:status", this.getStatus());
  }

  getStatus(): WorkerStatusSnapshot {
    return {
      name: "liquidation",
      enabled: this.cfg.LONG_LIQUIDATION_ENABLED && this.cfg.LONG_ENABLED,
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
