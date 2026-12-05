import type { FastifyReply, FastifyRequest } from "fastify";
import type { VaultService } from "../../services/vault/index.js";
import type { FifoService } from "../../services/fifo/index.js";
import type { TradingService } from "../../services/trading/index.js";
import type { AssetsService } from "../../services/assets/index.js";
import type { MarketDataService } from "../../services/market-data/index.js";
import type { NewsIntelligenceService } from "../../services/news-intelligence/index.js";
import type { AnalyticsService } from "../../services/analytics/index.js";
import type { MonitoringService } from "../../monitoring/index.js";
import type { KeeperTransactionExecutor } from "../../keeper/index.js";
import type { Repositories } from "../../database/repositories/index.js";
import { getSafeConfigSummary, type AppConfig } from "../../config/index.js";
import type { DiscoveredProtocol } from "../../blockchain/discovery/index.js";
import { ABI_MANIFEST } from "../../blockchain/abis/index.js";
import { buildApiDocsPayload } from "../docs/index.js";

export interface ApiServices {
  cfg: AppConfig;
  protocol: DiscoveredProtocol | null;
  repos: Repositories;
  vault: VaultService;
  fifo: FifoService;
  trading: TradingService;
  assets: AssetsService;
  marketData: MarketDataService;
  news: NewsIntelligenceService;
  analytics: AnalyticsService;
  monitoring: MonitoringService;
  txManager: KeeperTransactionExecutor | null;
}

export function createControllers(s: ApiServices) {
  return {
    // API Catalog & Docs
    apiDocs: async () => buildApiDocsPayload(s.cfg, s.protocol),

    // Vault
    vaultOverview: async () => s.vault.getOverview(),
    vaultBalanceSheet: async () => s.vault.getBalanceSheet(),
    vaultAssets: async () => s.vault.getAssets(),
    vaultLiquidity: async () => s.vault.getLiquidity(),
    vaultHistory: async (req: FastifyRequest<{ Querystring: { range?: string; interval?: "1h" | "1d" } }>) =>
      s.vault.getHistory(req.query.range, req.query.interval),
    vaultPerformance: async () => s.vault.getPerformance(),
    vaultHolders: async (req: FastifyRequest<{ Querystring: { limit?: string } }>) =>
      s.vault.getHolders(Number(req.query.limit ?? 100)),
    vaultOperations: async (req: FastifyRequest<{ Querystring: { limit?: string; offset?: string } }>) =>
      s.vault.getOperations(Number(req.query.limit ?? 50), Number(req.query.offset ?? 0)),
    vaultConfig: async () => s.vault.getConfig(),

    // FIFO
    fifoOverview: async () => s.fifo.getOverview(),
    fifoQueue: async (req: FastifyRequest<{ Querystring: { includeCompleted?: string } }>) =>
      s.fifo.getQueue(req.query.includeCompleted === "true"),
    fifoQueueById: async (req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const data = s.fifo.getRequestById(Number(req.params.id));
      if (!data) return reply.code(404).send({ error: "FIFO request not found" });
      return data;
    },
    fifoHistory: async (req: FastifyRequest<{ Querystring: { limit?: string; offset?: string } }>) =>
      s.fifo.getHistory(Number(req.query.limit ?? 50), Number(req.query.offset ?? 0)),
    fifoStats: async () => s.fifo.getStats(),
    fifoWallet: async (req: FastifyRequest<{ Params: { address: string } }>) =>
      s.fifo.getWalletRequests(req.params.address),

    // Trading
    tradingOverview: async () => s.trading.getOverview(),
    tradingPositions: async (
      req: FastifyRequest<{ Querystring: { status?: string; trader?: string; asset?: string; direction?: string } }>
    ) => s.trading.getPositions(req.query),
    tradingPositionById: async (req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const pos = await s.trading.getPositionById(req.params.id);
      if (!pos) return reply.code(404).send({ error: "Position not found" });
      return pos;
    },
    tradingOrders: async (
      req: FastifyRequest<{ Querystring: { status?: string; trader?: string; asset?: string; direction?: string } }>
    ) => s.trading.getOrders(req.query),
    tradingOrderById: async (req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const ord = s.trading.getOrderById(Number(req.params.id));
      if (!ord) return reply.code(404).send({ error: "Order not found" });
      return ord;
    },
    tradingHistory: async (
      req: FastifyRequest<{ Querystring: { trader?: string; asset?: string; limit?: string; offset?: string } }>
    ) =>
      s.trading.getHistory({
        trader: req.query.trader,
        asset: req.query.asset,
        limit: Number(req.query.limit ?? 50),
        offset: Number(req.query.offset ?? 0),
      }),
    tradingLiquidations: async (req: FastifyRequest<{ Querystring: { limit?: string; offset?: string } }>) =>
      s.trading.getLiquidations(Number(req.query.limit ?? 50), Number(req.query.offset ?? 0)),
    tradingByAsset: async (req: FastifyRequest<{ Params: { asset: string } }>) =>
      s.trading.getAssetTradingSummary(req.params.asset),

    // Assets & Market Data & Activity
    assetsList: async () => s.assets.getAllAssets(),
    assetDetail: async (req: FastifyRequest<{ Params: { symbol: string } }>, reply: FastifyReply) => {
      const data = s.assets.getAssetBySymbol(req.params.symbol);
      if (!data) return reply.code(404).send({ error: "Asset not found" });
      return data;
    },
    marketDataBySymbol: async (req: FastifyRequest<{ Params: { symbol: string } }>, reply: FastifyReply) => {
      const data = s.marketData.getAssetMarketData(req.params.symbol);
      if (!data) return reply.code(404).send({ error: "Tracked asset not found" });
      return data;
    },
    activityFeed: async (req: FastifyRequest<{ Querystring: { limit?: string; offset?: string } }>) =>
      s.analytics.getActivity(Number(req.query.limit ?? 50), Number(req.query.offset ?? 0)),

    // News
    newsList: async (req: FastifyRequest<{ Querystring: { limit?: string; offset?: string } }>) =>
      s.news.getNewsList(Number(req.query.limit ?? 30), Number(req.query.offset ?? 0)),
    newsAlerts: async (req: FastifyRequest<{ Querystring: { limit?: string } }>) =>
      s.news.getAlerts(Number(req.query.limit ?? 30)),
    newsMarket: async () => s.news.getMarketDigest(),
    newsByCompany: async (
      req: FastifyRequest<{ Params: { ticker: string }; Querystring: { limit?: string; offset?: string } }>
    ) => s.news.getCompanyNews(req.params.ticker, Number(req.query.limit ?? 30), Number(req.query.offset ?? 0)),
    newsById: async (req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      const art = s.news.getArticleById(req.params.id);
      if (!art) return reply.code(404).send({ error: "Article not found" });
      return art;
    },

    // Config, Health, Monitoring, Paymaster, Bots
    protocolConfig: async () => ({
      safeConfig: getSafeConfigSummary(s.cfg),
      abiManifest: {
        schemaVersion: ABI_MANIFEST.schemaVersion,
        sourceGitBranch: ABI_MANIFEST.sourceGitBranch,
        sourceGitCommit: ABI_MANIFEST.sourceGitCommit,
        verifiedSimplifiedCommit: ABI_MANIFEST.verifiedSimplifiedCommit,
      },
      discoveredProtocol: s.protocol,
    }),
    health: async () => s.monitoring.getSystemOverview(),
    monitoringOverview: async () => s.monitoring.getSystemOverview(),
    monitoringLogs: async (req: FastifyRequest<{ Querystring: { limit?: string; bot?: string } }>) =>
      s.repos.infra.getRecentBotLogs(Number(req.query.limit ?? 100), req.query.bot),
    monitoringProviders: async () => s.repos.infra.getProviderHealth(),
    paymasterStatus: async () =>
      s.txManager?.getPaymasterCompatStatus() ?? {
        active: s.cfg.KEEPER_EXECUTION_MODE === "PAYMASTER",
        applicable: s.cfg.KEEPER_EXECUTION_MODE === "PAYMASTER",
        executionMode: s.cfg.KEEPER_EXECUTION_MODE,
        configured: false,
      },
    paymasterOperations: async (req: FastifyRequest<{ Querystring: { limit?: string } }>) =>
      s.repos.infra.getRecentUserOps(Number(req.query.limit ?? 50)),
    keeperStatus: async () => {
      if (s.txManager) return s.txManager.getStatus();
      return {
        executionMode: s.cfg.KEEPER_EXECUTION_MODE,
        keeperEoaAddress: s.cfg.KEEPER_SIGNER_ADDRESS,
        smartAccountAddress: s.cfg.KEEPER_SMART_ACCOUNT_ADDRESS,
        ethBalanceWei: "0",
        ethBalanceFormatted: "0",
        ethBalanceWarning: true,
        ethBalanceTooLow: s.cfg.KEEPER_EXECUTION_MODE === "DIRECT",
        canSign: Boolean(s.cfg.KEEPER_SIGNER_PRIVATE_KEY),
        executionEnabled: s.cfg.BOT_EXECUTION_ENABLED,
        dryRun: s.cfg.BOT_DRY_RUN || !s.cfg.BOT_EXECUTION_ENABLED,
        currentGasPriceWei: null,
        dailyGasSpentWei: s.repos.infra.getDailyGasSpentWei(s.cfg.KEEPER_EXECUTION_MODE).toString(),
        dailyGasBudgetWei: s.cfg.keeperMaxDailyGasWei.toString(),
        remainingDailyGasBudgetWei: s.cfg.keeperMaxDailyGasWei.toString(),
        maxTxCostWei: s.cfg.keeperMaxTxCostWei.toString(),
        minEthBalanceWei: s.cfg.keeperMinEthBalanceWei.toString(),
        lowEthBalanceWarningWei: s.cfg.keeperLowEthBalanceWarningWei.toString(),
        ...s.repos.infra.getKeeperTransactionStats(s.cfg.KEEPER_EXECUTION_MODE),
        blockingReason: "Protocol discovery not initialized (BROKEX_VAULT_ADDRESS not configured)",
        paymaster: {
          active: s.cfg.KEEPER_EXECUTION_MODE === "PAYMASTER",
          applicable: s.cfg.KEEPER_EXECUTION_MODE === "PAYMASTER",
          mode: s.cfg.KEEPER_EXECUTION_MODE,
        },
      };
    },
    keeperOperations: async (
      req: FastifyRequest<{ Querystring: { mode?: string; status?: string; limit?: string; offset?: string } }>
    ) => {
      const modeRaw = req.query.mode?.toUpperCase();
      const mode = modeRaw === "DIRECT" || modeRaw === "PAYMASTER" ? modeRaw : undefined;
      return s.repos.infra.getKeeperOperations({
        mode,
        status: req.query.status,
        limit: Number(req.query.limit ?? 50),
        offset: Number(req.query.offset ?? 0),
      });
    },
    botsStatus: async () => {
      const overview = await s.monitoring.getSystemOverview();
      return {
        ...overview.bots,
        keeper: overview.keeper,
      };
    },
  };
}
