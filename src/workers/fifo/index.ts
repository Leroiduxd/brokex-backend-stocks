import type { PublicClient } from "viem";
import { ABIS } from "../../blockchain/abis/index.js";
import { readAbiContract, simulateAbiContract } from "../../blockchain/contracts/index.js";
import type { DiscoveredProtocol } from "../../blockchain/discovery/index.js";
import type { AppConfig } from "../../config/index.js";
import type { Repositories } from "../../database/repositories/index.js";
import type { SponsoredTransactionManager } from "../../paymaster/index.js";
import type { Logger } from "../../utils/logger.js";
import type { RealtimeEventBus } from "../../websocket/index.js";
import type { WorkerStatusSnapshot } from "../order-executor/index.js";

export class FifoKeeperWorker {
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
    if (!this.cfg.FIFO_KEEPER_ENABLED || this.running) return;
    this.running = true;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.cfg.FIFO_KEEPER_INTERVAL_MS);
    this.emitStatus();
  }

  stop() {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.emitStatus();
  }

  async tick(): Promise<void> {
    if (!this.cfg.FIFO_KEEPER_ENABLED || this.ticking) return;
    this.ticking = true;
    this.lastRunAt = Math.floor(Date.now() / 1000);

    try {
      const vault = this.protocol.contracts.vault;
      const [totalQueuedShares, queueHead, queueTail] = await Promise.all([
        readAbiContract<bigint>(this.client, {
          address: vault,
          abi: ABIS.BrokexVault,
          functionName: "totalQueuedShares",
        }),
        readAbiContract<bigint>(this.client, {
          address: vault,
          abi: ABIS.BrokexVault,
          functionName: "queueHead",
        }),
        readAbiContract<bigint>(this.client, {
          address: vault,
          abi: ABIS.BrokexVault,
          functionName: "queueTail",
        }),
      ]);

      this.processedCount++;

      if (totalQueuedShares === 0n || queueHead >= queueTail) {
        this.lastError = null;
        return;
      }

      const batchSize = 25n; // Well within MAX_FIFO_BATCH = 50
      let simResult: readonly [bigint, bigint];
      try {
        const sim = await simulateAbiContract<readonly [bigint, bigint]>(this.client, {
          address: vault,
          abi: ABIS.BrokexVault,
          functionName: "processWithdrawals",
          args: [batchSize],
          account: this.txManager.accountHandle.smartAccountAddress,
        });
        simResult = sim.result as readonly [bigint, bigint];
      } catch {
        return;
      }

      const [wouldProcessCount, wouldPayUsdc] = simResult;
      if (wouldProcessCount === 0n || wouldPayUsdc === 0n) {
        return;
      }

      const opKey = `processWithdrawals:${this.protocol.chainId}:${queueHead}:${totalQueuedShares}`;
      const result = await this.txManager.executeSponsoredOperation({
        opKey,
        targetContract: vault,
        abiName: "BrokexVault",
        functionName: "processWithdrawals",
        args: [batchSize],
      });

      this.repos.infra.logBot(
        "fifo",
        result.status === "FAILED" || result.status === "REVERTED" ? "error" : "info",
        `FIFO processWithdrawals(head=${queueHead}) -> ${result.status}`,
        result
      );

      if (result.executed) {
        this.executedCount++;
        this.lastSuccessAt = Math.floor(Date.now() / 1000);
        this.bus.broadcast("fifo:update", {
          event: "processWithdrawals",
          txHash: result.txHash,
          userOpHash: result.userOpHash,
        });
      }
      this.lastError = null;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.logger.error({ err: this.lastError }, "FifoKeeperWorker tick error");
      this.repos.infra.logBot("fifo", "error", this.lastError);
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
      name: "fifo",
      enabled: this.cfg.FIFO_KEEPER_ENABLED,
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
