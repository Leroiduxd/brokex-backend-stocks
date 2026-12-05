import type { BlockchainClients } from "../blockchain/clients/index.js";
import type { DiscoveredProtocol } from "../blockchain/discovery/index.js";
import { getSafeConfigSummary, type AppConfig } from "../config/index.js";
import { checkDatabaseHealth, type SqliteDb } from "../database/index.js";
import type { Repositories } from "../database/repositories/index.js";
import type { BlockchainIndexer } from "../indexer/index.js";
import type { KeeperTransactionExecutor } from "../keeper/index.js";
import type { RealtimeEventBus } from "../websocket/index.js";
import type { WorkerStatusSnapshot } from "../workers/order-executor/index.js";

export interface MonitoringDeps {
  cfg: AppConfig;
  db: SqliteDb;
  clients: BlockchainClients;
  protocol: DiscoveredProtocol | null;
  repos: Repositories;
  indexer: BlockchainIndexer | null;
  txManager: KeeperTransactionExecutor | null;
  workers: {
    orderExecutor: { getStatus: () => WorkerStatusSnapshot } | null;
    liquidation: { getStatus: () => WorkerStatusSnapshot } | null;
    fifo: { getStatus: () => WorkerStatusSnapshot } | null;
  };
  bus: RealtimeEventBus;
}

export class MonitoringService {
  constructor(private readonly deps: MonitoringDeps) {}

  async getSystemOverview() {
    const [rpcHealth, wsHealth] = await Promise.all([
      this.deps.clients.checkRpcHealth(),
      this.deps.clients.checkWsHealth(),
    ]);
    const sqliteHealth = checkDatabaseHealth(this.deps.db);
    const indexerStatus = this.deps.indexer?.getStatus() ?? {
      running: false,
      wsHealthy: false,
      lastIndexedBlock: 0,
      lastConfirmedBlock: 0,
      headBlock: Number(rpcHealth.blockNumber ?? 0),
      indexingDelayBlocks: 0,
      backfillCompleted: false,
      lastSyncAt: null,
      lastError: null,
    };

    const keeperStatus = this.deps.txManager ? await this.deps.txManager.getStatus() : null;
    const pmCompat = this.deps.txManager?.getPaymasterCompatStatus() ?? null;
    const paymasterStats = this.deps.repos.infra.getPaymasterStats();
    const isDirectMode = this.deps.cfg.KEEPER_EXECUTION_MODE === "DIRECT";

    const totalOps = Number(paymasterStats.total_ops ?? 0);
    const successOps = Number(paymasterStats.success_count ?? 0);
    const failedOps = Number(paymasterStats.failed_count ?? 0);
    const successRatePct = totalOps > 0 ? (successOps / totalOps) * 100 : null;

    const pmObj = (pmCompat?.paymaster as { healthy?: boolean } | undefined) ?? null;
    const bundlerObj = (pmCompat?.bundler as { healthy?: boolean } | undefined) ?? null;
    const paymasterHealthy = isDirectMode ? true : (pmObj?.healthy ?? false);
    const bundlerHealthy = isDirectMode ? true : (bundlerObj?.healthy ?? false);

    const keeperTxStats = this.deps.repos.infra.getKeeperTransactionStats();
    const lastSuccessLiq =
      keeperTxStats.lastSuccessfulLiquidation ??
      this.deps.db
        .prepare(
          `SELECT tx_hash, user_op_hash, updated_at FROM user_operations
           WHERE function_name = 'LongManager.liquidateLong' AND execution_status = 'SUCCESS'
           ORDER BY updated_at DESC LIMIT 1`
        )
        .get() ??
      null;

    const lastSuccessOrder =
      keeperTxStats.lastSuccessfulOrderExecution ??
      this.deps.db
        .prepare(
          `SELECT tx_hash, user_op_hash, updated_at FROM user_operations
           WHERE function_name = 'BrokexRouter.executeOrder' AND execution_status = 'SUCCESS'
           ORDER BY updated_at DESC LIMIT 1`
        )
        .get() ??
      null;

    const overview = {
      timestamp: Math.floor(Date.now() / 1000),
      chainId: this.deps.cfg.BASE_CHAIN_ID,
      baseHeadBlock: Number(rpcHealth.blockNumber ?? indexerStatus.headBlock ?? 0),
      lastIndexedBlock: indexerStatus.lastIndexedBlock,
      indexingDelayBlocks: indexerStatus.indexingDelayBlocks,
      health: {
        rpc: rpcHealth,
        ws: wsHealth,
        sqlite: sqliteHealth,
        keeperExecutionMode: this.deps.cfg.KEEPER_EXECUTION_MODE,
        paymasterApplicable: !isDirectMode,
        paymasterHealthy,
        bundlerHealthy,
      },
      discoveredContracts: this.deps.protocol?.contracts ?? null,
      activeMarketsCount: this.deps.protocol?.assets.filter((a) => a.active).length ?? 0,
      keeper: keeperStatus,
      bots: {
        executionMode: this.deps.cfg.KEEPER_EXECUTION_MODE,
        blockingReason: keeperStatus?.blockingReason ?? null,
        orderExecutor: this.deps.workers.orderExecutor?.getStatus() ?? null,
        longLiquidation: this.deps.workers.liquidation?.getStatus() ?? null,
        fifoKeeper: this.deps.workers.fifo?.getStatus() ?? null,
      },
      paymaster: {
        active: !isDirectMode,
        applicable: !isDirectMode,
        mode: this.deps.cfg.KEEPER_EXECUTION_MODE,
        status: pmCompat?.paymaster ?? null,
        bundler: pmCompat?.bundler ?? null,
        smartAccount: pmCompat?.smartAccount ?? null,
        sponsorshipRejections: Number(paymasterStats.sponsorship_rejections ?? 0),
        policyRejections: Number(paymasterStats.policy_rejections ?? 0),
        userOpSuccessRatePct: successRatePct,
        avgGasCostWei: paymasterStats.avgGasCostWei,
        failedTransactionsCount: failedOps,
        lastSuccessfulLiquidation: lastSuccessLiq,
        lastSuccessfulOrderExecution: lastSuccessOrder,
      },
      websocketClients: this.deps.bus.getClientCount(),
      config: getSafeConfigSummary(this.deps.cfg),
    };

    this.deps.repos.infra.recordSystemHealthSnapshot({
      chainId: this.deps.cfg.BASE_CHAIN_ID,
      baseHeadBlock: overview.baseHeadBlock,
      lastIndexedBlock: overview.lastIndexedBlock,
      wsHealthy: wsHealth.ok,
      rpcHealthy: rpcHealth.ok,
      sqliteHealthy: sqliteHealth.ok,
      paymasterHealthy: overview.health.paymasterHealthy,
      bundlerHealthy: overview.health.bundlerHealthy,
      snapshot: overview,
    });

    this.deps.bus.broadcast("system:health", overview);
    return overview;
  }
}
