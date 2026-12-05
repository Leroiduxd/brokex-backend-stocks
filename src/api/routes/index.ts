import type { FastifyInstance } from "fastify";
import { createControllers, type ApiServices } from "../controllers/index.js";

export function registerApiRoutes(app: FastifyInstance, services: ApiServices) {
  const c = createControllers(services);

  // Health & API Docs root
  app.get("/health", c.health);
  app.get("/api/v1", c.apiDocs);
  app.get("/api/v1/docs", c.apiDocs);
  app.get("/api/v1/health", c.health);
  app.get("/api/v1/config", c.protocolConfig);

  // Vault
  app.get("/api/v1/vault/overview", c.vaultOverview);
  app.get("/api/v1/vault/balance-sheet", c.vaultBalanceSheet);
  app.get("/api/v1/vault/assets", c.vaultAssets);
  app.get("/api/v1/vault/liquidity", c.vaultLiquidity);
  app.get("/api/v1/vault/history", c.vaultHistory);
  app.get("/api/v1/vault/performance", c.vaultPerformance);
  app.get("/api/v1/vault/holders", c.vaultHolders);
  app.get("/api/v1/vault/operations", c.vaultOperations);
  app.get("/api/v1/vault/config", c.vaultConfig);

  // FIFO
  app.get("/api/v1/fifo/overview", c.fifoOverview);
  app.get("/api/v1/fifo/queue", c.fifoQueue);
  app.get("/api/v1/fifo/queue/:id", c.fifoQueueById);
  app.get("/api/v1/fifo/history", c.fifoHistory);
  app.get("/api/v1/fifo/stats", c.fifoStats);
  app.get("/api/v1/fifo/wallet/:address", c.fifoWallet);

  // Trading
  app.get("/api/v1/trading/overview", c.tradingOverview);
  app.get("/api/v1/trading/positions", c.tradingPositions);
  app.get("/api/v1/trading/positions/:id", c.tradingPositionById);
  app.get("/api/v1/trading/orders", c.tradingOrders);
  app.get("/api/v1/trading/orders/:id", c.tradingOrderById);
  app.get("/api/v1/trading/history", c.tradingHistory);
  app.get("/api/v1/trading/liquidations", c.tradingLiquidations);
  app.get("/api/v1/trading/asset/:asset", c.tradingByAsset);

  // Convenience top-level aliases matching Section 18
  app.get("/api/v1/positions", c.tradingPositions);
  app.get("/api/v1/orders", c.tradingOrders);
  app.get("/api/v1/liquidations", c.tradingLiquidations);
  app.get("/api/v1/activity", c.activityFeed);

  // Assets & External Market Data
  app.get("/api/v1/assets", c.assetsList);
  app.get("/api/v1/assets/:symbol", c.assetDetail);
  app.get("/api/v1/market-data/:symbol", c.marketDataBySymbol);

  // AI Financial News (static routes registered before :id param)
  app.get("/api/v1/news", c.newsList);
  app.get("/api/v1/news/alerts", c.newsAlerts);
  app.get("/api/v1/news/market", c.newsMarket);
  app.get("/api/v1/news/company/:ticker", c.newsByCompany);
  app.get("/api/v1/news/:id", c.newsById);

  // Monitoring, Keeper, Paymaster & Bots
  app.get("/api/v1/monitoring/overview", c.monitoringOverview);
  app.get("/api/v1/monitoring/logs", c.monitoringLogs);
  app.get("/api/v1/monitoring/providers", c.monitoringProviders);
  app.get("/api/v1/keeper/status", c.keeperStatus);
  app.get("/api/v1/keeper/operations", c.keeperOperations);
  app.get("/api/v1/paymaster/status", c.paymasterStatus);
  app.get("/api/v1/paymaster/operations", c.paymasterOperations);
  app.get("/api/v1/bots/status", c.botsStatus);
}
