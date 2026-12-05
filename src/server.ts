import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import { ABI_MANIFEST } from "./blockchain/abis/index.js";
import { createBlockchainClients, type BlockchainClients } from "./blockchain/clients/index.js";
import { discoverProtocol, type DiscoveredProtocol } from "./blockchain/discovery/index.js";
import { loadConfig, type AppConfig } from "./config/index.js";
import { openDatabase, type SqliteDb } from "./database/index.js";
import { createRepositories, type Repositories } from "./database/repositories/index.js";
import { BlockchainIndexer } from "./indexer/index.js";
import { MonitoringService } from "./monitoring/index.js";
import { createKeeperExecutor, type KeeperTransactionExecutor } from "./keeper/index.js";
import { AnalyticsService } from "./services/analytics/index.js";
import { AssetsService } from "./services/assets/index.js";
import { FifoService } from "./services/fifo/index.js";
import { MarketDataService } from "./services/market-data/index.js";
import { NewsIntelligenceService } from "./services/news-intelligence/index.js";
import { TradingService } from "./services/trading/index.js";
import { VaultService } from "./services/vault/index.js";
import { createLogger, type Logger } from "./utils/logger.js";
import { stringifyWithBigInt } from "./utils/math.js";
import { RealtimeEventBus } from "./websocket/index.js";
import { FifoKeeperWorker } from "./workers/fifo/index.js";
import { LongLiquidationWorker } from "./workers/liquidation/index.js";
import { OrderExecutorWorker } from "./workers/order-executor/index.js";
import { registerApiRoutes } from "./api/routes/index.js";

export interface BrokexAppContext {
  app: FastifyInstance;
  cfg: AppConfig;
  db: SqliteDb;
  repos: Repositories;
  clients: BlockchainClients;
  protocol: DiscoveredProtocol | null;
  indexer: BlockchainIndexer | null;
  txManager: KeeperTransactionExecutor | null;
  orderExecutor: OrderExecutorWorker | null;
  liquidationWorker: LongLiquidationWorker | null;
  fifoKeeper: FifoKeeperWorker | null;
  marketData: MarketDataService;
  news: NewsIntelligenceService;
  monitoring: MonitoringService;
  bus: RealtimeEventBus;
  logger: Logger;
  close: () => Promise<void>;
}

export interface BuildAppOptions {
  configOverrides?: Partial<Record<string, string>>;
  startBackgroundWorkers?: boolean;
  skipDiscovery?: boolean;
}

export async function buildBrokexApp(options: BuildAppOptions = {}): Promise<BrokexAppContext> {
  const cfg = loadConfig(options.configOverrides);
  const logger = createLogger(cfg.LOG_LEVEL);
  const db = openDatabase(cfg.databasePath, logger);
  const repos = createRepositories(db);
  const clients = createBlockchainClients(cfg, logger);
  const bus = new RealtimeEventBus(logger);

  let protocol: DiscoveredProtocol | null = null;
  if (!options.skipDiscovery && cfg.BROKEX_VAULT_ADDRESS) {
    protocol = await discoverProtocol(clients.httpClient, cfg, logger);
    const abiHashes: Record<string, string> = {};
    for (const [k, v] of Object.entries(ABI_MANIFEST.contracts)) {
      abiHashes[k] = v.abiHash;
    }
    repos.blockchain.saveDiscoveredProtocol(protocol, abiHashes);
  } else if (!cfg.BROKEX_VAULT_ADDRESS) {
    logger.warn(
      "BROKEX_VAULT_ADDRESS is not configured; starting in market-data/news/readiness mode until Vault address is supplied."
    );
  }

  let txManager: KeeperTransactionExecutor | null = null;
  let indexer: BlockchainIndexer | null = null;
  let orderExecutor: OrderExecutorWorker | null = null;
  let liquidationWorker: LongLiquidationWorker | null = null;
  let fifoKeeper: FifoKeeperWorker | null = null;

  if (protocol) {
    txManager = await createKeeperExecutor({
      publicClient: clients.httpClient,
      cfg,
      protocol,
      repos,
      bus,
      logger,
    });
    indexer = new BlockchainIndexer(clients, protocol, cfg, repos, bus, logger);
    txManager.setOnOperationExecuted?.(async () => {
      await indexer?.pollTick();
      await indexer?.reconcileTick();
    });
    orderExecutor = new OrderExecutorWorker(
      clients.httpClient,
      protocol,
      cfg,
      repos,
      txManager,
      bus,
      logger
    );
    liquidationWorker = new LongLiquidationWorker(
      clients.httpClient,
      protocol,
      cfg,
      repos,
      txManager,
      bus,
      logger
    );
    fifoKeeper = new FifoKeeperWorker(
      clients.httpClient,
      protocol,
      cfg,
      repos,
      txManager,
      bus,
      logger
    );
  }

  const vault = new VaultService(clients.httpClient, protocol, cfg, repos);
  const fifo = new FifoService(clients.httpClient, protocol, cfg, repos);
  const trading = new TradingService(clients.httpClient, protocol, cfg, repos);
  const assets = new AssetsService(protocol, cfg, repos);
  const marketData = new MarketDataService(clients.httpClient, protocol, cfg, repos, bus, logger);
  const news = new NewsIntelligenceService(cfg, repos, bus, logger);
  const analytics = new AnalyticsService(cfg, repos);
  const monitoring = new MonitoringService({
    cfg,
    db,
    clients,
    protocol,
    repos,
    indexer,
    txManager,
    workers: {
      orderExecutor,
      liquidation: liquidationWorker,
      fifo: fifoKeeper,
    },
    bus,
  });

  const app = Fastify({ logger: false });
  app.setReplySerializer((payload) => stringifyWithBigInt(payload));
  await app.register(cors, {
    origin: cfg.corsOriginsList.length > 0 ? cfg.corsOriginsList : true,
  });
  await app.register(websocket);

  bus.registerRoutes(app);
  registerApiRoutes(app, {
    cfg,
    protocol,
    repos,
    vault,
    fifo,
    trading,
    assets,
    marketData,
    news,
    analytics,
    monitoring,
    txManager,
  });

  if (options.startBackgroundWorkers !== false) {
    if (indexer) await indexer.start();
    orderExecutor?.start();
    liquidationWorker?.start();
    fifoKeeper?.start();
    marketData.start();
    news.start();
  }

  const close = async () => {
    orderExecutor?.stop();
    liquidationWorker?.stop();
    fifoKeeper?.stop();
    marketData.stop();
    news.stop();
    if (indexer) await indexer.stop();
    await app.close();
    await clients.close();
    db.close();
  };

  return {
    app,
    cfg,
    db,
    repos,
    clients,
    protocol,
    indexer,
    txManager,
    orderExecutor,
    liquidationWorker,
    fifoKeeper,
    marketData,
    news,
    monitoring,
    bus,
    logger,
    close,
  };
}

// Direct CLI or PM2 fork entrypoint (skip auto-start when imported by Vitest or scripts)
const entryArg = process.argv[1] ?? "";
const isDirectEntry =
  !process.env.VITEST &&
  (entryArg.endsWith("/server.ts") ||
    entryArg.endsWith("/server.js") ||
    entryArg.includes("ProcessContainerFork"));

if (isDirectEntry) {
  buildBrokexApp()
    .then(async (ctx) => {
      await ctx.app.listen({ port: ctx.cfg.PORT, host: ctx.cfg.HOST });
      ctx.logger.info(
        { port: ctx.cfg.PORT, host: ctx.cfg.HOST, dryRun: ctx.cfg.BOT_DRY_RUN },
        "Brokex V1 Backend listening"
      );

      const shutdown = async () => {
        ctx.logger.info("Shutting down Brokex V1 Backend...");
        await ctx.close();
        process.exit(0);
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
    })
    .catch((err) => {
      console.error("Fatal startup error:", err);
      process.exit(1);
    });
}
