import type { BlockchainClients } from "../blockchain/clients/index.js";
import type { DiscoveredProtocol } from "../blockchain/discovery/index.js";
import type { AppConfig } from "../config/index.js";
import type { Repositories } from "../database/repositories/index.js";
import type { Logger } from "../utils/logger.js";
import type { RealtimeEventBus } from "../websocket/index.js";
import { EventProcessor } from "./backfill/index.js";
import { detectAndHandleReorg, runHistoricalBackfill } from "./listeners/index.js";
import { reconcileProtocolState } from "./reconciliation/index.js";

export class BlockchainIndexer {
  private readonly processor: EventProcessor;
  private pollTimer: NodeJS.Timeout | null = null;
  private reconcileTimer: NodeJS.Timeout | null = null;
  private unwatchWs: (() => void) | null = null;
  private running = false;
  private wsHealthy = false;
  private syncing = false;

  constructor(
    private readonly clients: BlockchainClients,
    private readonly protocol: DiscoveredProtocol,
    private readonly cfg: AppConfig,
    private readonly repos: Repositories,
    private readonly bus: RealtimeEventBus,
    private readonly logger: Logger
  ) {
    this.processor = new EventProcessor(
      clients.httpClient,
      protocol,
      repos,
      bus,
      logger,
      cfg.SHORT_ENABLED
    );
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;

    // 1. Initial historical backfill + state reconciliation
    await runHistoricalBackfill({
      client: this.clients.httpClient,
      protocol: this.protocol,
      repos: this.repos,
      processor: this.processor,
      batchSize: this.cfg.INDEXER_BATCH_SIZE,
      confirmations: this.cfg.INDEXER_CONFIRMATIONS,
      logger: this.logger,
    });

    await reconcileProtocolState({
      client: this.clients.httpClient,
      protocol: this.protocol,
      cfg: this.cfg,
      repos: this.repos,
      bus: this.bus,
      logger: this.logger,
    });

    // 2. Start live WebSocket block listener with automatic HTTP polling fallback
    this.startWsListener();

    this.pollTimer = setInterval(() => {
      void this.pollTick();
    }, this.cfg.INDEXER_POLL_INTERVAL_MS);

    this.reconcileTimer = setInterval(() => {
      void this.reconcileTick();
    }, this.cfg.INDEXER_RECONCILE_INTERVAL_MS);
  }

  private startWsListener() {
    if (!this.clients.wsClient) {
      this.wsHealthy = false;
      return;
    }

    try {
      this.unwatchWs = this.clients.wsClient.watchBlockNumber({
        onBlockNumber: () => {
          this.wsHealthy = true;
          void this.pollTick();
        },
        onError: (err) => {
          this.wsHealthy = false;
          this.logger.warn({ err: err.message }, "WebSocket block listener error; relying on HTTP polling fallback");
        },
      });
      this.wsHealthy = true;
    } catch (err) {
      this.wsHealthy = false;
      this.logger.warn({ err }, "Failed to attach WebSocket block watcher");
    }
  }

  async pollTick(): Promise<void> {
    if (!this.running || this.syncing) return;
    this.syncing = true;
    try {
      const reorgBlock = await detectAndHandleReorg({
        client: this.clients.httpClient,
        protocol: this.protocol,
        repos: this.repos,
        logger: this.logger,
      });

      const head = Number(await this.clients.httpClient.getBlockNumber());
      const safeHead = Math.max(0, head - this.cfg.INDEXER_CONFIRMATIONS);
      const state = this.repos.blockchain.getIndexerState(this.protocol.chainId);
      const fromBlock = reorgBlock
        ? reorgBlock
        : state
        ? Math.max(this.protocol.deploymentBlock, state.last_indexed_block + 1)
        : this.protocol.deploymentBlock;

      if (fromBlock <= safeHead) {
        const eventsCount = await this.processor.fetchAndProcessRange(fromBlock, safeHead, true);
        const block = await this.clients.httpClient.getBlock({ blockNumber: BigInt(safeHead) });
        this.repos.blockchain.upsertBlock({
          chainId: this.protocol.chainId,
          blockNumber: safeHead,
          blockHash: block.hash,
          parentHash: block.parentHash,
          timestamp: Number(block.timestamp),
        });
        this.repos.blockchain.upsertIndexerState({
          chainId: this.protocol.chainId,
          lastIndexedBlock: safeHead,
          lastConfirmedBlock: safeHead,
          lastBlockHash: block.hash,
          headBlock: head,
          backfillCompleted: true,
          wsConnected: this.wsHealthy,
          lastError: null,
        });
        if (eventsCount > 0) {
          this.repos.blockchain.recordSyncCheckpoint({
            chainId: this.protocol.chainId,
            checkpointType: "live",
            fromBlock,
            toBlock: safeHead,
            eventsCount,
            status: "success",
          });
        }
      } else {
        this.repos.blockchain.upsertIndexerState({
          chainId: this.protocol.chainId,
          lastIndexedBlock: state?.last_indexed_block ?? safeHead,
          lastConfirmedBlock: safeHead,
          lastBlockHash: state?.last_block_hash ?? null,
          headBlock: head,
          backfillCompleted: true,
          wsConnected: this.wsHealthy,
          lastError: null,
        });
      }
      this.repos.infra.recordProviderHealth({ providerName: "base-rpc", status: "HEALTHY" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error({ err: msg }, "Indexer pollTick failed");
      this.repos.infra.recordProviderHealth({
        providerName: "base-rpc",
        status: "DEGRADED",
        errorMessage: msg,
      });
    } finally {
      this.syncing = false;
    }
  }

  async reconcileTick(): Promise<void> {
    if (!this.running) return;
    try {
      await reconcileProtocolState({
        client: this.clients.httpClient,
        protocol: this.protocol,
        cfg: this.cfg,
        repos: this.repos,
        bus: this.bus,
        logger: this.logger,
      });
    } catch (err) {
      this.logger.warn({ err }, "Periodic state reconciliation failed");
    }
  }

  getStatus() {
    const state = this.repos.blockchain.getIndexerState(this.protocol.chainId);
    return {
      running: this.running,
      wsHealthy: this.wsHealthy,
      lastIndexedBlock: state?.last_indexed_block ?? 0,
      lastConfirmedBlock: state?.last_confirmed_block ?? 0,
      headBlock: state?.head_block ?? 0,
      indexingDelayBlocks: state ? Math.max(0, state.head_block - state.last_indexed_block) : 0,
      backfillCompleted: Boolean(state?.backfill_completed),
      lastSyncAt: state?.last_sync_at ?? null,
      lastError: state?.last_error ?? null,
    };
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.reconcileTimer) clearInterval(this.reconcileTimer);
    if (this.unwatchWs) this.unwatchWs();
  }
}
