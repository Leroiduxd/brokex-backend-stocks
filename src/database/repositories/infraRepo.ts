import type { SqliteDb } from "../index.js";
import { stringifyWithBigInt } from "../../utils/math.js";

export class InfraRepository {
  constructor(private readonly db: SqliteDb) {}

  acquireUserOpLock(params: {
    opKey: string;
    chainId: number;
    smartAccount: string;
    entryPoint: string;
    targetContract: string;
    functionSelector: string;
    functionName: string;
    calldataHex: string;
    dryRun: boolean;
  }): boolean {
    const now = Math.floor(Date.now() / 1000);
    // Allow re-acquiring only if no active PENDING/SUBMITTED/SUCCESS lock exists for opKey
    const existing = this.db
      .prepare("SELECT execution_status FROM user_operations WHERE op_key = ?")
      .get(params.opKey) as { execution_status: string } | undefined;

    if (
      existing &&
      ["PENDING", "SUBMITTED", "SUCCESS"].includes(existing.execution_status)
    ) {
      return false;
    }

    if (existing) {
      this.db
        .prepare(
          `UPDATE user_operations SET
             execution_status = ?,
             sponsorship_status = ?,
             calldata_hex = ?,
             dry_run = ?,
             revert_reason = NULL,
             updated_at = ?
           WHERE op_key = ?`
        )
        .run(
          params.dryRun ? "DRY_RUN" : "PENDING",
          params.dryRun ? "DRY_RUN" : "PENDING",
          params.calldataHex,
          params.dryRun ? 1 : 0,
          now,
          params.opKey
        );
      return true;
    }

    const res = this.db
      .prepare(
        `INSERT INTO user_operations (
          op_key, chain_id, smart_account, entry_point, target_contract,
          function_selector, function_name, calldata_hex, sponsorship_status,
          execution_status, dry_run, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(op_key) DO NOTHING`
      )
      .run(
        params.opKey,
        params.chainId,
        params.smartAccount.toLowerCase(),
        params.entryPoint.toLowerCase(),
        params.targetContract.toLowerCase(),
        params.functionSelector,
        params.functionName,
        params.calldataHex,
        params.dryRun ? "DRY_RUN" : "PENDING",
        params.dryRun ? "DRY_RUN" : "PENDING",
        params.dryRun ? 1 : 0,
        now,
        now
      );
    return res.changes > 0;
  }

  updateUserOp(
    opKey: string,
    patch: {
      userOpHash?: string | null;
      txHash?: string | null;
      nonce?: string | null;
      sponsorshipStatus?: "PENDING" | "SPONSORED" | "REJECTED" | "DRY_RUN";
      executionStatus?: "PENDING" | "SUBMITTED" | "SUCCESS" | "REVERTED" | "FAILED" | "DRY_RUN";
      gasUsed?: string | null;
      actualGasCostWei?: string | null;
      revertReason?: string | null;
    }
  ) {
    this.db
      .prepare(
        `UPDATE user_operations SET
           user_op_hash = COALESCE(@userOpHash, user_op_hash),
           tx_hash = COALESCE(@txHash, tx_hash),
           nonce = COALESCE(@nonce, nonce),
           sponsorship_status = COALESCE(@sponsorshipStatus, sponsorship_status),
           execution_status = COALESCE(@executionStatus, execution_status),
           gas_used = COALESCE(@gasUsed, gas_used),
           actual_gas_cost_wei = COALESCE(@actualGasCostWei, actual_gas_cost_wei),
           revert_reason = COALESCE(@revertReason, revert_reason),
           updated_at = @updatedAt
         WHERE op_key = @opKey`
      )
      .run({
        opKey,
        userOpHash: patch.userOpHash ?? null,
        txHash: patch.txHash ?? null,
        nonce: patch.nonce ?? null,
        sponsorshipStatus: patch.sponsorshipStatus ?? null,
        executionStatus: patch.executionStatus ?? null,
        gasUsed: patch.gasUsed ?? null,
        actualGasCostWei: patch.actualGasCostWei ?? null,
        revertReason: patch.revertReason ?? null,
        updatedAt: Math.floor(Date.now() / 1000),
      });
  }

  recordPaymasterOperation(params: {
    opKey: string;
    chainId: number;
    smartAccount: string;
    targetContract: string;
    functionSelector: string;
    policyAllowed: boolean;
    policyReason?: string;
    sponsorshipRequested: boolean;
    sponsorshipGranted: boolean;
    paymasterAndData?: string | null;
    estimatedGasCostWei?: string | null;
    actualGasCostWei?: string | null;
    userOpHash?: string | null;
    txHash?: string | null;
    errorMessage?: string | null;
  }) {
    this.db
      .prepare(
        `INSERT INTO paymaster_operations (
          op_key, chain_id, smart_account, target_contract, function_selector,
          policy_allowed, policy_reason, sponsorship_requested, sponsorship_granted,
          paymaster_and_data, estimated_gas_cost_wei, actual_gas_cost_wei,
          user_op_hash, tx_hash, error_message, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        params.opKey,
        params.chainId,
        params.smartAccount.toLowerCase(),
        params.targetContract.toLowerCase(),
        params.functionSelector,
        params.policyAllowed ? 1 : 0,
        params.policyReason ?? null,
        params.sponsorshipRequested ? 1 : 0,
        params.sponsorshipGranted ? 1 : 0,
        params.paymasterAndData ?? null,
        params.estimatedGasCostWei ?? null,
        params.actualGasCostWei ?? null,
        params.userOpHash ?? null,
        params.txHash ?? null,
        params.errorMessage ?? null,
        Math.floor(Date.now() / 1000)
      );
  }

  logBot(botName: string, level: "info" | "warn" | "error", message: string, context?: unknown) {
    this.db
      .prepare(
        `INSERT INTO bot_logs (bot_name, level, message, context_json, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(
        botName,
        level,
        message,
        context !== undefined ? stringifyWithBigInt(context) : null,
        Math.floor(Date.now() / 1000)
      );
  }

  recordProviderHealth(params: {
    providerName: string;
    status: "HEALTHY" | "DEGRADED" | "DOWN" | "DISABLED";
    latencyMs?: number;
    errorMessage?: string;
  }) {
    const now = Math.floor(Date.now() / 1000);
    const ok = params.status === "HEALTHY";
    this.db
      .prepare(
        `INSERT INTO provider_health (
          provider_name, status, last_success_at, last_error_at, last_error_message,
          latency_ms, consecutive_failures, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(provider_name) DO UPDATE SET
          status = excluded.status,
          last_success_at = CASE WHEN excluded.status = 'HEALTHY' THEN excluded.updated_at ELSE provider_health.last_success_at END,
          last_error_at = CASE WHEN excluded.status != 'HEALTHY' THEN excluded.updated_at ELSE provider_health.last_error_at END,
          last_error_message = COALESCE(excluded.last_error_message, provider_health.last_error_message),
          latency_ms = COALESCE(excluded.latency_ms, provider_health.latency_ms),
          consecutive_failures = CASE WHEN excluded.status = 'HEALTHY' THEN 0 ELSE provider_health.consecutive_failures + 1 END,
          updated_at = excluded.updated_at`
      )
      .run(
        params.providerName,
        params.status,
        ok ? now : null,
        ok ? null : now,
        params.errorMessage ?? null,
        params.latencyMs ?? null,
        ok ? 0 : 1,
        now
      );

    if (!ok && params.errorMessage) {
      this.db
        .prepare("INSERT INTO provider_errors (provider_name, error_message, created_at) VALUES (?, ?, ?)")
        .run(params.providerName, params.errorMessage, now);
    }
  }

  recordSystemHealthSnapshot(params: {
    chainId: number;
    baseHeadBlock: number;
    lastIndexedBlock: number;
    wsHealthy: boolean;
    rpcHealthy: boolean;
    sqliteHealthy: boolean;
    paymasterHealthy: boolean;
    bundlerHealthy: boolean;
    snapshot: unknown;
  }) {
    const delay = Math.max(0, params.baseHeadBlock - params.lastIndexedBlock);
    this.db
      .prepare(
        `INSERT INTO system_health (
          chain_id, base_head_block, last_indexed_block, indexing_delay_blocks,
          ws_healthy, rpc_healthy, sqlite_healthy, paymaster_healthy, bundler_healthy,
          snapshot_json, recorded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        params.chainId,
        params.baseHeadBlock,
        params.lastIndexedBlock,
        delay,
        params.wsHealthy ? 1 : 0,
        params.rpcHealthy ? 1 : 0,
        params.sqliteHealthy ? 1 : 0,
        params.paymasterHealthy ? 1 : 0,
        params.bundlerHealthy ? 1 : 0,
        stringifyWithBigInt(params.snapshot),
        Math.floor(Date.now() / 1000)
      );
  }

  getPaymasterStats() {
    const totals = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total_requests,
           SUM(CASE WHEN policy_allowed = 0 THEN 1 ELSE 0 END) AS policy_rejections,
           SUM(CASE WHEN sponsorship_requested = 1 AND sponsorship_granted = 0 THEN 1 ELSE 0 END) AS sponsorship_rejections,
           SUM(CASE WHEN sponsorship_granted = 1 THEN 1 ELSE 0 END) AS sponsorship_granted
         FROM paymaster_operations`
      )
      .get() as {
      total_requests: number | null;
      policy_rejections: number | null;
      sponsorship_rejections: number | null;
      sponsorship_granted: number | null;
    };

    const userOps = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total_ops,
           SUM(CASE WHEN execution_status = 'SUCCESS' THEN 1 ELSE 0 END) AS success_count,
           SUM(CASE WHEN execution_status IN ('REVERTED', 'FAILED') THEN 1 ELSE 0 END) AS failed_count,
           SUM(CASE WHEN execution_status = 'DRY_RUN' THEN 1 ELSE 0 END) AS dry_run_count
         FROM user_operations`
      )
      .get() as {
      total_ops: number | null;
      success_count: number | null;
      failed_count: number | null;
      dry_run_count: number | null;
    };

    const gasRows = this.db
      .prepare("SELECT actual_gas_cost_wei FROM user_operations WHERE actual_gas_cost_wei IS NOT NULL")
      .all() as Array<{ actual_gas_cost_wei: string }>;

    let totalGasCost = 0n;
    for (const r of gasRows) {
      totalGasCost += BigInt(r.actual_gas_cost_wei);
    }
    const avgGasCostWei = gasRows.length > 0 ? (totalGasCost / BigInt(gasRows.length)).toString() : "0";

    const todayStart = Math.floor(Date.now() / 86400_000) * 86400;
    const todayRows = this.db
      .prepare(
        "SELECT COALESCE(actual_gas_cost_wei, estimated_gas_cost_wei) AS cost FROM paymaster_operations WHERE created_at >= ? AND sponsorship_granted = 1"
      )
      .all(todayStart) as Array<{ cost: string | null }>;
    let spentTodayWei = 0n;
    for (const r of todayRows) {
      if (r.cost) spentTodayWei += BigInt(r.cost);
    }

    return {
      ...totals,
      ...userOps,
      avgGasCostWei,
      spentTodayWei: spentTodayWei.toString(),
    };
  }

  getRecentUserOps(limit = 50) {
    return this.db.prepare("SELECT * FROM user_operations ORDER BY id DESC LIMIT ?").all(limit);
  }

  getRecentBotLogs(limit = 100, botName?: string) {
    if (botName) {
      return this.db
        .prepare("SELECT * FROM bot_logs WHERE bot_name = ? ORDER BY id DESC LIMIT ?")
        .all(botName, limit);
    }
    return this.db.prepare("SELECT * FROM bot_logs ORDER BY id DESC LIMIT ?").all(limit);
  }

  getProviderHealth() {
    return this.db.prepare("SELECT * FROM provider_health ORDER BY provider_name ASC").all();
  }

  private getUtcDayKey(tsSec = Math.floor(Date.now() / 1000)): string {
    return new Date(tsSec * 1000).toISOString().slice(0, 10);
  }

  acquireKeeperTxLock(params: {
    opKey: string;
    chainId: number;
    executionMode: "DIRECT" | "PAYMASTER";
    signerAddress: string;
    smartAccount?: string | null;
    targetContract: string;
    functionSelector: string;
    functionName: string;
    calldataHex: string;
    dryRun: boolean;
  }): boolean {
    const now = Math.floor(Date.now() / 1000);
    const existing = this.db
      .prepare("SELECT status FROM keeper_transactions WHERE op_key = ?")
      .get(params.opKey) as { status: string } | undefined;

    if (existing && ["PENDING", "SUBMITTED", "SUCCESS"].includes(existing.status)) {
      return false;
    }

    const initialStatus = params.dryRun ? "DRY_RUN" : "PENDING";
    if (existing) {
      this.db
        .prepare(
          `UPDATE keeper_transactions SET
             execution_mode = ?,
             signer_address = ?,
             smart_account = ?,
             calldata_hex = ?,
             status = ?,
             dry_run = ?,
             error_reason = NULL,
             updated_at = ?
           WHERE op_key = ?`
        )
        .run(
          params.executionMode,
          params.signerAddress.toLowerCase(),
          params.smartAccount ? params.smartAccount.toLowerCase() : null,
          params.calldataHex,
          initialStatus,
          params.dryRun ? 1 : 0,
          now,
          params.opKey
        );
      return true;
    }

    const res = this.db
      .prepare(
        `INSERT INTO keeper_transactions (
          op_key, chain_id, execution_mode, signer_address, smart_account,
          target_contract, function_selector, function_name, calldata_hex,
          status, dry_run, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(op_key) DO NOTHING`
      )
      .run(
        params.opKey,
        params.chainId,
        params.executionMode,
        params.signerAddress.toLowerCase(),
        params.smartAccount ? params.smartAccount.toLowerCase() : null,
        params.targetContract.toLowerCase(),
        params.functionSelector,
        params.functionName,
        params.calldataHex,
        initialStatus,
        params.dryRun ? 1 : 0,
        now,
        now
      );
    return res.changes > 0;
  }

  updateKeeperTx(
    opKey: string,
    patch: {
      nonce?: string | null;
      txHash?: string | null;
      userOpHash?: string | null;
      status?: "PENDING" | "SUBMITTED" | "SUCCESS" | "REVERTED" | "FAILED" | "REJECTED" | "DRY_RUN" | "DROPPED";
      estimatedGas?: string | null;
      estimatedMaxCostWei?: string | null;
      l2GasUsed?: string | null;
      effectiveGasPriceWei?: string | null;
      l1FeeWei?: string | null;
      actualGasCostWei?: string | null;
      blockNumber?: number | null;
      errorReason?: string | null;
    }
  ) {
    this.db
      .prepare(
        `UPDATE keeper_transactions SET
           nonce = COALESCE(@nonce, nonce),
           tx_hash = COALESCE(@txHash, tx_hash),
           user_op_hash = COALESCE(@userOpHash, user_op_hash),
           status = COALESCE(@status, status),
           estimated_gas = COALESCE(@estimatedGas, estimated_gas),
           estimated_max_cost_wei = COALESCE(@estimatedMaxCostWei, estimated_max_cost_wei),
           l2_gas_used = COALESCE(@l2GasUsed, l2_gas_used),
           effective_gas_price_wei = COALESCE(@effectiveGasPriceWei, effective_gas_price_wei),
           l1_fee_wei = COALESCE(@l1FeeWei, l1_fee_wei),
           actual_gas_cost_wei = COALESCE(@actualGasCostWei, actual_gas_cost_wei),
           block_number = COALESCE(@blockNumber, block_number),
           error_reason = COALESCE(@errorReason, error_reason),
           updated_at = @updatedAt
         WHERE op_key = @opKey`
      )
      .run({
        opKey,
        nonce: patch.nonce ?? null,
        txHash: patch.txHash ?? null,
        userOpHash: patch.userOpHash ?? null,
        status: patch.status ?? null,
        estimatedGas: patch.estimatedGas ?? null,
        estimatedMaxCostWei: patch.estimatedMaxCostWei ?? null,
        l2GasUsed: patch.l2GasUsed ?? null,
        effectiveGasPriceWei: patch.effectiveGasPriceWei ?? null,
        l1FeeWei: patch.l1FeeWei ?? null,
        actualGasCostWei: patch.actualGasCostWei ?? null,
        blockNumber: patch.blockNumber ?? null,
        errorReason: patch.errorReason ?? null,
        updatedAt: Math.floor(Date.now() / 1000),
      });
  }

  getPendingDirectTxs(chainId: number) {
    return this.db
      .prepare(
        `SELECT * FROM keeper_transactions
         WHERE chain_id = ? AND execution_mode = 'DIRECT' AND status = 'SUBMITTED'
         ORDER BY id ASC`
      )
      .all(chainId) as Array<{
      id: number;
      op_key: string;
      signer_address: string;
      nonce: string | null;
      tx_hash: string | null;
      function_name: string;
      target_contract: string;
      created_at: number;
      updated_at: number;
    }>;
  }

  getMaxSubmittedDirectNonce(chainId: number, signerAddress: string): bigint | null {
    const rows = this.db
      .prepare(
        `SELECT nonce FROM keeper_transactions
         WHERE chain_id = ? AND execution_mode = 'DIRECT' AND signer_address = ?
           AND status IN ('SUBMITTED', 'SUCCESS', 'REVERTED') AND nonce IS NOT NULL`
      )
      .all(chainId, signerAddress.toLowerCase()) as Array<{ nonce: string }>;
    let maxNonce: bigint | null = null;
    for (const r of rows) {
      const n = BigInt(r.nonce);
      if (maxNonce === null || n > maxNonce) maxNonce = n;
    }
    return maxNonce;
  }

  addDailyGasSpent(executionMode: "DIRECT" | "PAYMASTER", gasCostWei: bigint) {
    if (gasCostWei < 0n) return;
    const dayUtc = this.getUtcDayKey();
    const now = Math.floor(Date.now() / 1000);
    const existing = this.db
      .prepare("SELECT spent_wei, tx_count FROM keeper_daily_gas WHERE day_utc = ? AND execution_mode = ?")
      .get(dayUtc, executionMode) as { spent_wei: string; tx_count: number } | undefined;

    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO keeper_daily_gas (day_utc, execution_mode, spent_wei, tx_count, updated_at)
           VALUES (?, ?, ?, 1, ?)`
        )
        .run(dayUtc, executionMode, gasCostWei.toString(), now);
      return;
    }

    const updated = BigInt(existing.spent_wei) + gasCostWei;
    this.db
      .prepare(
        `UPDATE keeper_daily_gas SET spent_wei = ?, tx_count = tx_count + 1, updated_at = ?
         WHERE day_utc = ? AND execution_mode = ?`
      )
      .run(updated.toString(), now, dayUtc, executionMode);
  }

  getDailyGasSpentWei(executionMode: "DIRECT" | "PAYMASTER"): bigint {
    const dayUtc = this.getUtcDayKey();
    const row = this.db
      .prepare("SELECT spent_wei FROM keeper_daily_gas WHERE day_utc = ? AND execution_mode = ?")
      .get(dayUtc, executionMode) as { spent_wei: string } | undefined;
    return row ? BigInt(row.spent_wei) : 0n;
  }

  getKeeperTransactionStats(executionMode?: "DIRECT" | "PAYMASTER") {
    const whereClause = executionMode ? "WHERE execution_mode = ?" : "";
    const params = executionMode ? [executionMode] : [];
    const counts = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN status = 'SUCCESS' THEN 1 ELSE 0 END) AS successful_transactions,
           SUM(CASE WHEN status IN ('FAILED', 'REVERTED', 'REJECTED', 'DROPPED') THEN 1 ELSE 0 END) AS failed_transactions,
           SUM(CASE WHEN status IN ('PENDING', 'SUBMITTED') THEN 1 ELSE 0 END) AS pending_transactions,
           SUM(CASE WHEN status = 'DRY_RUN' THEN 1 ELSE 0 END) AS dry_run_transactions
         FROM keeper_transactions ${whereClause}`
      )
      .get(...params) as {
      total: number | null;
      successful_transactions: number | null;
      failed_transactions: number | null;
      pending_transactions: number | null;
      dry_run_transactions: number | null;
    };

    const lastSuccessOrderExecution = this.db
      .prepare(
        `SELECT op_key, execution_mode, tx_hash, user_op_hash, actual_gas_cost_wei, block_number, updated_at
         FROM keeper_transactions
         WHERE function_name = 'BrokexRouter.executeOrder' AND status = 'SUCCESS'
         ORDER BY updated_at DESC LIMIT 1`
      )
      .get() ?? null;

    const lastSuccessLiquidation = this.db
      .prepare(
        `SELECT op_key, execution_mode, tx_hash, user_op_hash, actual_gas_cost_wei, block_number, updated_at
         FROM keeper_transactions
         WHERE function_name = 'LongManager.liquidateLong' AND status = 'SUCCESS'
         ORDER BY updated_at DESC LIMIT 1`
      )
      .get() ?? null;

    const lastSuccessFifoProcessing = this.db
      .prepare(
        `SELECT op_key, execution_mode, tx_hash, user_op_hash, actual_gas_cost_wei, block_number, updated_at
         FROM keeper_transactions
         WHERE function_name = 'BrokexVault.processWithdrawals' AND status = 'SUCCESS'
         ORDER BY updated_at DESC LIMIT 1`
      )
      .get() ?? null;

    return {
      total: Number(counts.total ?? 0),
      successfulTransactions: Number(counts.successful_transactions ?? 0),
      failedTransactions: Number(counts.failed_transactions ?? 0),
      pendingTransactions: Number(counts.pending_transactions ?? 0),
      dryRunTransactions: Number(counts.dry_run_transactions ?? 0),
      lastSuccessfulOrderExecution: lastSuccessOrderExecution,
      lastSuccessfulLiquidation: lastSuccessLiquidation,
      lastSuccessfulFifoProcessing: lastSuccessFifoProcessing,
    };
  }

  getKeeperOperations(options: {
    mode?: "DIRECT" | "PAYMASTER";
    status?: string;
    limit?: number;
    offset?: number;
  } = {}) {
    const conditions: string[] = [];
    const args: unknown[] = [];
    if (options.mode) {
      conditions.push("execution_mode = ?");
      args.push(options.mode);
    }
    if (options.status) {
      conditions.push("status = ?");
      args.push(options.status.toUpperCase());
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const offset = Math.max(options.offset ?? 0, 0);
    return this.db
      .prepare(`SELECT * FROM keeper_transactions ${where} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...args, limit, offset);
  }
}
