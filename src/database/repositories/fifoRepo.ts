import type { SqliteDb } from "../index.js";

export class FifoRepository {
  constructor(private readonly db: SqliteDb) {}

  recordWithdrawalRequested(params: {
    chainId: number;
    requestId: number;
    owner: string;
    shares: bigint;
    blockNumber: number;
    timestamp: number;
    txHash: string;
    logIndex: number;
  }) {
    const owner = params.owner.toLowerCase();
    const txHash = params.txHash.toLowerCase();
    const now = Math.floor(Date.now() / 1000);

    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO fifo_requests (
            chain_id, request_id, owner, requested_shares, shares_remaining,
            assets_paid_usdc, status, requested_at, created_block, created_tx_hash, updated_at
          ) VALUES (?, ?, ?, ?, ?, '0', 'PENDING', ?, ?, ?, ?)
          ON CONFLICT(chain_id, request_id) DO UPDATE SET
            owner = excluded.owner,
            requested_shares = excluded.requested_shares`
        )
        .run(
          params.chainId,
          params.requestId,
          owner,
          params.shares.toString(),
          params.shares.toString(),
          params.timestamp,
          params.blockNumber,
          txHash,
          now
        );

      this.db
        .prepare(
          `INSERT INTO fifo_events (
            chain_id, request_id, event_type, owner, shares_delta, assets_paid_usdc,
            block_number, timestamp, tx_hash, log_index
          ) VALUES (?, ?, 'REQUESTED', ?, ?, '0', ?, ?, ?, ?)
          ON CONFLICT(chain_id, tx_hash, log_index) DO NOTHING`
        )
        .run(
          params.chainId,
          params.requestId,
          owner,
          params.shares.toString(),
          params.blockNumber,
          params.timestamp,
          txHash,
          params.logIndex
        );
    });
    tx();
  }

  recordWithdrawalProcessed(params: {
    chainId: number;
    requestId: number;
    owner: string;
    sharesBurned: bigint;
    assetsPaid: bigint;
    completed: boolean;
    blockNumber: number;
    timestamp: number;
    txHash: string;
    logIndex: number;
  }) {
    const owner = params.owner.toLowerCase();
    const txHash = params.txHash.toLowerCase();
    const now = Math.floor(Date.now() / 1000);

    const tx = this.db.transaction(() => {
      const insertHist = this.db
        .prepare(
          `INSERT INTO fifo_payment_history (
            chain_id, request_id, owner, shares_burned, assets_paid_usdc,
            completed, block_number, timestamp, tx_hash, log_index
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(chain_id, tx_hash, log_index) DO NOTHING`
        )
        .run(
          params.chainId,
          params.requestId,
          owner,
          params.sharesBurned.toString(),
          params.assetsPaid.toString(),
          params.completed ? 1 : 0,
          params.blockNumber,
          params.timestamp,
          txHash,
          params.logIndex
        );

      if (insertHist.changes === 0) return;

      this.db
        .prepare(
          `INSERT INTO fifo_events (
            chain_id, request_id, event_type, owner, shares_delta, assets_paid_usdc,
            block_number, timestamp, tx_hash, log_index
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(chain_id, tx_hash, log_index) DO NOTHING`
        )
        .run(
          params.chainId,
          params.requestId,
          params.completed ? "COMPLETED" : "PARTIAL_PAID",
          owner,
          params.sharesBurned.toString(),
          params.assetsPaid.toString(),
          params.blockNumber,
          params.timestamp,
          txHash,
          params.logIndex
        );

      const cur = this.db
        .prepare("SELECT shares_remaining, assets_paid_usdc FROM fifo_requests WHERE chain_id = ? AND request_id = ?")
        .get(params.chainId, params.requestId) as
        | { shares_remaining: string; assets_paid_usdc: string }
        | undefined;

      if (cur) {
        const rem = BigInt(cur.shares_remaining);
        const nextRem = params.completed ? 0n : rem > params.sharesBurned ? rem - params.sharesBurned : 0n;
        const nextPaid = BigInt(cur.assets_paid_usdc) + params.assetsPaid;
        const status = params.completed || nextRem === 0n ? "COMPLETED" : "PARTIALLY_FILLED";

        this.db
          .prepare(
            `UPDATE fifo_requests SET
               shares_remaining = ?,
               assets_paid_usdc = ?,
               status = ?,
               completed_at = CASE WHEN ? = 'COMPLETED' THEN ? ELSE completed_at END,
               completed_tx_hash = CASE WHEN ? = 'COMPLETED' THEN ? ELSE completed_tx_hash END,
               updated_at = ?
             WHERE chain_id = ? AND request_id = ?`
          )
          .run(
            nextRem.toString(),
            nextPaid.toString(),
            status,
            status,
            params.timestamp,
            status,
            txHash,
            now,
            params.chainId,
            params.requestId
          );
      }
    });
    tx();
  }

  reconcileRequestFromChain(params: {
    chainId: number;
    requestId: number;
    owner: string;
    sharesRemaining: bigint;
    requestedAt: number;
  }) {
    const existing = this.db
      .prepare("SELECT request_id FROM fifo_requests WHERE chain_id = ? AND request_id = ?")
      .get(params.chainId, params.requestId);

    const status = params.sharesRemaining === 0n ? "COMPLETED" : "PENDING";
    const now = Math.floor(Date.now() / 1000);

    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO fifo_requests (
            chain_id, request_id, owner, requested_shares, shares_remaining,
            assets_paid_usdc, status, requested_at, created_block, created_tx_hash, updated_at
          ) VALUES (?, ?, ?, ?, ?, '0', ?, ?, 0, '0x', ?)`
        )
        .run(
          params.chainId,
          params.requestId,
          params.owner.toLowerCase(),
          params.sharesRemaining.toString(),
          params.sharesRemaining.toString(),
          status,
          params.requestedAt,
          now
        );
    } else {
      this.db
        .prepare(
          `UPDATE fifo_requests SET
             shares_remaining = ?,
             status = CASE WHEN ? = '0' THEN 'COMPLETED' ELSE status END,
             updated_at = ?
           WHERE chain_id = ? AND request_id = ?`
        )
        .run(params.sharesRemaining.toString(), params.sharesRemaining.toString(), now, params.chainId, params.requestId);
    }
  }

  getQueue(chainId: number, includeCompleted = false) {
    const where = includeCompleted ? "chain_id = ?" : "chain_id = ? AND status != 'COMPLETED'";
    return this.db.prepare(`SELECT * FROM fifo_requests WHERE ${where} ORDER BY request_id ASC`).all(chainId);
  }

  getRequestById(chainId: number, requestId: number) {
    const req = this.db
      .prepare("SELECT * FROM fifo_requests WHERE chain_id = ? AND request_id = ?")
      .get(chainId, requestId);
    if (!req) return null;
    const payments = this.db
      .prepare("SELECT * FROM fifo_payment_history WHERE chain_id = ? AND request_id = ? ORDER BY block_number ASC, log_index ASC")
      .all(chainId, requestId);
    return { request: req, payments };
  }

  getByWallet(chainId: number, owner: string) {
    return this.db
      .prepare("SELECT * FROM fifo_requests WHERE chain_id = ? AND owner = ? ORDER BY request_id DESC")
      .all(chainId, owner.toLowerCase());
  }

  getHistory(chainId: number, limit = 50, offset = 0) {
    return this.db
      .prepare("SELECT * FROM fifo_payment_history WHERE chain_id = ? ORDER BY block_number DESC, log_index DESC LIMIT ? OFFSET ?")
      .all(chainId, limit, offset);
  }

  getStats(chainId: number) {
    return this.db
      .prepare(
        `SELECT
           COUNT(*) AS total_requests,
           SUM(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END) AS pending_count,
           SUM(CASE WHEN status = 'PARTIALLY_FILLED' THEN 1 ELSE 0 END) AS partially_filled_count,
           SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) AS completed_count
         FROM fifo_requests WHERE chain_id = ?`
      )
      .get(chainId);
  }
}
