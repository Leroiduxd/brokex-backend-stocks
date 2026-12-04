import type { SqliteDb } from "../index.js";
import type { VaultLiveSnapshot } from "../../blockchain/readers/index.js";

export class VaultRepository {
  constructor(private readonly db: SqliteDb) {}

  insertVaultSnapshot(chainId: number, snap: VaultLiveSnapshot, aaveEnabled: boolean) {
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO vault_snapshots (
            chain_id, block_number, timestamp, total_assets_usdc, total_supply_shares,
            lp_price_usdc_18, idle_usdc, aave_supplied_usdc, outstanding_long_debt_usdc,
            long_debt_index_ray, total_long_debt_shares, total_queued_shares,
            queued_withdrawal_assets_usdc, available_liquidity_usdc, total_unclaimed_usdc,
            utilization_bps, long_apr_bps, brokex_accrued_revenue_usdc, aave_enabled
          ) VALUES (
            @chainId, @blockNumber, @timestamp, @totalAssetsUsdc, @totalSupplyShares,
            @lpPrice18, @idleUsdc, @aaveSuppliedUsdc, @outstandingLongDebtUsdc,
            @longDebtIndexRay, @totalLongDebtShares, @totalQueuedShares,
            @queuedWithdrawalAssetsUsdc, @availableLiquidityUsdc, @totalUnclaimedUsdc,
            @utilizationBps, @longAprBps, @brokexAccruedRevenueUsdc, @aaveEnabled
          )`
        )
        .run({
          chainId,
          blockNumber: snap.blockNumber,
          timestamp: snap.timestamp,
          totalAssetsUsdc: snap.totalAssetsUsdc.toString(),
          totalSupplyShares: snap.totalSupplyShares.toString(),
          lpPrice18: snap.lpPrice18.toString(),
          idleUsdc: snap.idleUsdc.toString(),
          aaveSuppliedUsdc: snap.aaveSuppliedUsdc.toString(),
          outstandingLongDebtUsdc: snap.outstandingLongDebtUsdc.toString(),
          longDebtIndexRay: snap.longDebtIndexRay.toString(),
          totalLongDebtShares: snap.totalLongDebtShares.toString(),
          totalQueuedShares: snap.totalQueuedShares.toString(),
          queuedWithdrawalAssetsUsdc: snap.queuedWithdrawalAssetsUsdc.toString(),
          availableLiquidityUsdc: snap.availableLiquidityForNewLongsUsdc.toString(),
          totalUnclaimedUsdc: snap.totalUnclaimedUsdc.toString(),
          utilizationBps: snap.utilizationBps,
          longAprBps: snap.longAprBps,
          brokexAccruedRevenueUsdc: snap.brokexAccruedRevenueUsdc.toString(),
          aaveEnabled: aaveEnabled ? 1 : 0,
        });

      this.db
        .prepare(
          `INSERT INTO lp_price_history (chain_id, block_number, timestamp, lp_price_18, total_assets_usdc, total_supply_shares)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(
          chainId,
          snap.blockNumber,
          snap.timestamp,
          snap.lpPrice18.toString(),
          snap.totalAssetsUsdc.toString(),
          snap.totalSupplyShares.toString()
        );

      this.db
        .prepare(
          `INSERT INTO liquidity_history (chain_id, block_number, timestamp, idle_usdc, aave_supplied_usdc, reserved_fifo_usdc, available_for_longs_usdc)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          chainId,
          snap.blockNumber,
          snap.timestamp,
          snap.idleUsdc.toString(),
          snap.aaveSuppliedUsdc.toString(),
          snap.queuedWithdrawalAssetsUsdc.toString(),
          snap.availableLiquidityForNewLongsUsdc.toString()
        );

      this.db
        .prepare(
          `INSERT INTO yield_history (chain_id, block_number, timestamp, long_apr_bps, long_debt_index_ray, aave_supply_apy_bps, note)
           VALUES (?, ?, ?, ?, ?, 0, ?)`
        )
        .run(
          chainId,
          snap.blockNumber,
          snap.timestamp,
          snap.longAprBps,
          snap.longDebtIndexRay.toString(),
          aaveEnabled ? "Aave enabled" : "Aave disabled (V1 LONG ONLY)"
        );

      const hourBucket = Math.floor(snap.timestamp / 3600) * 3600;
      const dayBucket = Math.floor(snap.timestamp / 86400) * 86400;
      for (const [label, bucket] of [
        ["1h", hourBucket],
        ["1d", dayBucket],
      ] as const) {
        this.db
          .prepare(
            `INSERT INTO vault_metrics_history (
              chain_id, bucket_ts, interval_label, total_assets_usdc, total_supply_shares,
              available_liquidity_usdc, outstanding_long_debt_usdc, utilization_bps, long_apr_bps
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(chain_id, interval_label, bucket_ts) DO UPDATE SET
              total_assets_usdc = excluded.total_assets_usdc,
              total_supply_shares = excluded.total_supply_shares,
              available_liquidity_usdc = excluded.available_liquidity_usdc,
              outstanding_long_debt_usdc = excluded.outstanding_long_debt_usdc,
              utilization_bps = excluded.utilization_bps,
              long_apr_bps = excluded.long_apr_bps`
          )
          .run(
            chainId,
            bucket,
            label,
            snap.totalAssetsUsdc.toString(),
            snap.totalSupplyShares.toString(),
            snap.availableLiquidityForNewLongsUsdc.toString(),
            snap.outstandingLongDebtUsdc.toString(),
            snap.utilizationBps,
            snap.longAprBps
          );
      }
    });
    tx();
  }

  recordVaultOperation(params: {
    chainId: number;
    txHash: string;
    logIndex: number;
    blockNumber: number;
    timestamp: number;
    operationType: "DEPOSIT" | "WITHDRAW" | "BORROW_LONG" | "SHORT_BACKSTOP" | "AAVE_DEPOSIT" | "AAVE_WITHDRAW";
    sender?: string | null;
    owner?: string | null;
    receiver?: string | null;
    assetsUsdc: bigint;
    shares: bigint;
  }) {
    this.db
      .prepare(
        `INSERT INTO vault_operations (
          chain_id, tx_hash, log_index, block_number, timestamp, operation_type,
          sender, owner, receiver, assets_usdc, shares
        ) VALUES (
          @chainId, @txHash, @logIndex, @blockNumber, @timestamp, @operationType,
          @sender, @owner, @receiver, @assetsUsdc, @shares
        )
        ON CONFLICT(chain_id, tx_hash, log_index) DO NOTHING`
      )
      .run({
        chainId: params.chainId,
        txHash: params.txHash.toLowerCase(),
        logIndex: params.logIndex,
        blockNumber: params.blockNumber,
        timestamp: params.timestamp,
        operationType: params.operationType,
        sender: params.sender?.toLowerCase() ?? null,
        owner: params.owner?.toLowerCase() ?? null,
        receiver: params.receiver?.toLowerCase() ?? null,
        assetsUsdc: params.assetsUsdc.toString(),
        shares: params.shares.toString(),
      });
  }

  applyLpTransfer(params: {
    chainId: number;
    from: string;
    to: string;
    shares: bigint;
    blockNumber: number;
    timestamp: number;
    txHash: string;
    logIndex: number;
  }) {
    const zero = "0x0000000000000000000000000000000000000000";
    const from = params.from.toLowerCase();
    const to = params.to.toLowerCase();
    const now = Math.floor(Date.now() / 1000);

    const tx = this.db.transaction(() => {
      const res = this.db
        .prepare(
          `INSERT INTO lp_transfer_history (chain_id, from_address, to_address, shares, block_number, timestamp, tx_hash, log_index)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(chain_id, tx_hash, log_index) DO NOTHING`
        )
        .run(
          params.chainId,
          from,
          to,
          params.shares.toString(),
          params.blockNumber,
          params.timestamp,
          params.txHash.toLowerCase(),
          params.logIndex
        );

      if (res.changes === 0) return;

      if (from !== zero) {
        const cur = this.db
          .prepare("SELECT balance_shares FROM lp_holders WHERE chain_id = ? AND address = ?")
          .get(params.chainId, from) as { balance_shares: string } | undefined;
        const prev = cur ? BigInt(cur.balance_shares) : 0n;
        const next = prev > params.shares ? prev - params.shares : 0n;
        this.db
          .prepare(
            `INSERT INTO lp_holders (chain_id, address, balance_shares, last_transfer_block, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(chain_id, address) DO UPDATE SET
               balance_shares = excluded.balance_shares,
               last_transfer_block = excluded.last_transfer_block,
               updated_at = excluded.updated_at`
          )
          .run(params.chainId, from, next.toString(), params.blockNumber, now);
      }

      if (to !== zero) {
        const cur = this.db
          .prepare("SELECT balance_shares FROM lp_holders WHERE chain_id = ? AND address = ?")
          .get(params.chainId, to) as { balance_shares: string } | undefined;
        const prev = cur ? BigInt(cur.balance_shares) : 0n;
        const next = prev + params.shares;
        this.db
          .prepare(
            `INSERT INTO lp_holders (chain_id, address, balance_shares, last_transfer_block, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(chain_id, address) DO UPDATE SET
               balance_shares = excluded.balance_shares,
               last_transfer_block = excluded.last_transfer_block,
               updated_at = excluded.updated_at`
          )
          .run(params.chainId, to, next.toString(), params.blockNumber, now);
      }
    });
    tx();
  }

  getLatestVaultSnapshot(chainId: number) {
    return this.db
      .prepare("SELECT * FROM vault_snapshots WHERE chain_id = ? ORDER BY id DESC LIMIT 1")
      .get(chainId) as Record<string, unknown> | undefined;
  }

  getVaultHistory(chainId: number, fromTs: number, interval: "1h" | "1d" = "1h") {
    return this.db
      .prepare(
        `SELECT * FROM vault_metrics_history
         WHERE chain_id = ? AND interval_label = ? AND bucket_ts >= ?
         ORDER BY bucket_ts ASC`
      )
      .all(chainId, interval, fromTs);
  }

  getLpPriceHistory(chainId: number, limit = 200) {
    return this.db
      .prepare(
        `SELECT * FROM lp_price_history WHERE chain_id = ? ORDER BY timestamp DESC LIMIT ?`
      )
      .all(chainId, limit);
  }

  getVaultOperations(chainId: number, limit = 50, offset = 0) {
    return this.db
      .prepare(
        `SELECT * FROM vault_operations WHERE chain_id = ? ORDER BY block_number DESC, log_index DESC LIMIT ? OFFSET ?`
      )
      .all(chainId, limit, offset);
  }

  getLpHolders(chainId: number, limit = 100) {
    return this.db
      .prepare(
        `SELECT * FROM lp_holders WHERE chain_id = ? AND CAST(balance_shares AS INTEGER) > 0
         ORDER BY LENGTH(balance_shares) DESC, balance_shares DESC LIMIT ?`
      )
      .all(chainId, limit);
  }
}
