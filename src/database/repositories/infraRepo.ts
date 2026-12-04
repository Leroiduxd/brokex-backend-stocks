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
}
