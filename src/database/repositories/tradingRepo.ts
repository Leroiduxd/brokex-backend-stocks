import type { SqliteDb } from "../index.js";
import { isLongOrderType, orderTypeName } from "../../utils/math.js";

export class TradingRepository {
  constructor(private readonly db: SqliteDb) {}

  recordLongOpenedOrIncreased(params: {
    chainId: number;
    trader: string;
    asset: string;
    marginUsdc: bigint;
    leverageBps: number;
    borrowedUsdc: bigint;
    sharesReceived: bigint;
    openFeeUsdc: bigint;
    execPrice18: bigint;
    isIncrease: boolean;
    blockNumber: number;
    timestamp: number;
    txHash: string;
    logIndex: number;
    onChainShares?: bigint;
    onChainDebtShares?: bigint;
    onChainReserved?: bigint;
    onChainEpoch?: number;
  }) {
    const trader = params.trader.toLowerCase();
    const asset = params.asset.toLowerCase();
    const txHash = params.txHash.toLowerCase();
    const now = Math.floor(Date.now() / 1000);
    const notional = params.marginUsdc + params.borrowedUsdc;

    const tx = this.db.transaction(() => {
      const insertTrade = this.db
        .prepare(
          `INSERT INTO trades (
            chain_id, tx_hash, log_index, block_number, timestamp, trader, asset,
            direction, action, margin_usdc, borrowed_usdc, shares, fee_usdc,
            exec_price_18, leverage_bps
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'LONG', ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(chain_id, tx_hash, log_index) DO NOTHING`
        )
        .run(
          params.chainId,
          txHash,
          params.logIndex,
          params.blockNumber,
          params.timestamp,
          trader,
          asset,
          params.isIncrease ? "INCREASE" : "OPEN",
          params.marginUsdc.toString(),
          params.borrowedUsdc.toString(),
          params.sharesReceived.toString(),
          params.openFeeUsdc.toString(),
          params.execPrice18.toString(),
          params.leverageBps
        );

      if (insertTrade.changes === 0) return;

      const cur = this.db
        .prepare(
          "SELECT * FROM positions WHERE chain_id = ? AND trader = ? AND asset = ? AND direction = 'LONG'"
        )
        .get(params.chainId, trader, asset) as
        | {
            shares: string;
            debt_shares: string;
            collateral_usdc: string;
            entry_notional_usdc: string;
            position_epoch: number;
          }
        | undefined;

      const prevShares = cur && cur.shares !== "0" ? BigInt(cur.shares) : 0n;
      const newShares = params.onChainShares ?? prevShares + params.sharesReceived;
      const newDebtShares = params.onChainDebtShares ?? (cur ? BigInt(cur.debt_shares) : 0n);
      const prevCollateral = cur && prevShares > 0n ? BigInt(cur.collateral_usdc) : 0n;
      const newCollateral = prevCollateral + (params.marginUsdc - params.openFeeUsdc);
      const prevNotional = cur && prevShares > 0n ? BigInt(cur.entry_notional_usdc) : 0n;
      const newNotional = prevNotional + (notional - params.openFeeUsdc);
      const epoch = params.onChainEpoch ?? (cur ? (prevShares === 0n ? cur.position_epoch + 1 : cur.position_epoch) : 1);

      this.db
        .prepare(
          `INSERT INTO positions (
            chain_id, trader, asset, direction, shares, debt_shares, reserved_close_shares,
            collateral_usdc, entry_notional_usdc, avg_entry_price_18, position_epoch,
            status, opened_at, closed_at, last_tx_hash, updated_at
          ) VALUES (?, ?, ?, 'LONG', ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, NULL, ?, ?)
          ON CONFLICT(chain_id, trader, asset, direction) DO UPDATE SET
            shares = excluded.shares,
            debt_shares = excluded.debt_shares,
            reserved_close_shares = excluded.reserved_close_shares,
            collateral_usdc = excluded.collateral_usdc,
            entry_notional_usdc = excluded.entry_notional_usdc,
            avg_entry_price_18 = excluded.avg_entry_price_18,
            position_epoch = excluded.position_epoch,
            status = 'OPEN',
            opened_at = CASE WHEN positions.shares = '0' THEN excluded.opened_at ELSE positions.opened_at END,
            closed_at = NULL,
            last_tx_hash = excluded.last_tx_hash,
            updated_at = excluded.updated_at`
        )
        .run(
          params.chainId,
          trader,
          asset,
          newShares.toString(),
          newDebtShares.toString(),
          (params.onChainReserved ?? 0n).toString(),
          newCollateral.toString(),
          newNotional.toString(),
          params.execPrice18.toString(),
          epoch,
          params.timestamp,
          txHash,
          now
        );

      this.db
        .prepare(
          `INSERT INTO position_history (
            chain_id, trader, asset, direction, position_epoch, event_type,
            shares_after, debt_shares_after, exec_price_18, block_number, timestamp, tx_hash, log_index
          ) VALUES (?, ?, ?, 'LONG', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          params.chainId,
          trader,
          asset,
          epoch,
          params.isIncrease ? "LONG_INCREASED" : "LONG_OPENED",
          newShares.toString(),
          newDebtShares.toString(),
          params.execPrice18.toString(),
          params.blockNumber,
          params.timestamp,
          txHash,
          params.logIndex
        );
    });
    tx();
  }

  recordLongClosed(params: {
    chainId: number;
    trader: string;
    asset: string;
    sharesClosed: bigint;
    usdcProceeds: bigint;
    debtRepaid: bigint;
    badDebt: bigint;
    closeFeeUsdc: bigint;
    traderPayout: bigint;
    execPrice18: bigint;
    blockNumber: number;
    timestamp: number;
    txHash: string;
    logIndex: number;
    onChainShares?: bigint;
    onChainDebtShares?: bigint;
    onChainReserved?: bigint;
    onChainEpoch?: number;
  }) {
    const trader = params.trader.toLowerCase();
    const asset = params.asset.toLowerCase();
    const txHash = params.txHash.toLowerCase();
    const now = Math.floor(Date.now() / 1000);

    const tx = this.db.transaction(() => {
      const cur = this.db
        .prepare("SELECT * FROM positions WHERE chain_id = ? AND trader = ? AND asset = ? AND direction = 'LONG'")
        .get(params.chainId, trader, asset) as
        | {
            shares: string;
            debt_shares: string;
            collateral_usdc: string;
            entry_notional_usdc: string;
            position_epoch: number;
          }
        | undefined;

      const prevShares = cur ? BigInt(cur.shares) : params.sharesClosed;
      const proportionalCollateral =
        cur && prevShares > 0n ? (BigInt(cur.collateral_usdc) * params.sharesClosed) / prevShares : 0n;
      const realizedPnl = params.traderPayout - proportionalCollateral;

      const insertTrade = this.db
        .prepare(
          `INSERT INTO trades (
            chain_id, tx_hash, log_index, block_number, timestamp, trader, asset,
            direction, action, shares, usdc_proceeds, debt_repaid_usdc, bad_debt_usdc,
            fee_usdc, trader_payout_usdc, exec_price_18, realized_pnl_usdc
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'LONG', 'CLOSE', ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(chain_id, tx_hash, log_index) DO NOTHING`
        )
        .run(
          params.chainId,
          txHash,
          params.logIndex,
          params.blockNumber,
          params.timestamp,
          trader,
          asset,
          params.sharesClosed.toString(),
          params.usdcProceeds.toString(),
          params.debtRepaid.toString(),
          params.badDebt.toString(),
          params.closeFeeUsdc.toString(),
          params.traderPayout.toString(),
          params.execPrice18.toString(),
          realizedPnl.toString()
        );

      if (insertTrade.changes === 0) return;

      if (params.debtRepaid > 0n || params.badDebt > 0n) {
        this.db
          .prepare(
            `INSERT INTO repayments (
              chain_id, trader, asset, source, debt_repaid_usdc, bad_debt_usdc,
              block_number, timestamp, tx_hash, log_index
            ) VALUES (?, ?, ?, 'CLOSE', ?, ?, ?, ?, ?, ?)`
          )
          .run(
            params.chainId,
            trader,
            asset,
            params.debtRepaid.toString(),
            params.badDebt.toString(),
            params.blockNumber,
            params.timestamp,
            txHash,
            params.logIndex
          );
      }

      const nextShares = params.onChainShares ?? (prevShares > params.sharesClosed ? prevShares - params.sharesClosed : 0n);
      const nextDebtShares = params.onChainDebtShares ?? (nextShares === 0n ? 0n : BigInt(cur?.debt_shares ?? "0"));
      const nextCollateral =
        cur && BigInt(cur.collateral_usdc) > proportionalCollateral
          ? BigInt(cur.collateral_usdc) - proportionalCollateral
          : 0n;
      const status = nextShares === 0n ? "CLOSED" : "OPEN";
      const epoch = params.onChainEpoch ?? cur?.position_epoch ?? 0;

      this.db
        .prepare(
          `INSERT INTO positions (
            chain_id, trader, asset, direction, shares, debt_shares, reserved_close_shares,
            collateral_usdc, entry_notional_usdc, avg_entry_price_18, position_epoch,
            status, opened_at, closed_at, last_tx_hash, updated_at
          ) VALUES (?, ?, ?, 'LONG', ?, ?, ?, ?, '0', ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(chain_id, trader, asset, direction) DO UPDATE SET
            shares = excluded.shares,
            debt_shares = excluded.debt_shares,
            reserved_close_shares = excluded.reserved_close_shares,
            collateral_usdc = excluded.collateral_usdc,
            position_epoch = excluded.position_epoch,
            status = excluded.status,
            closed_at = CASE WHEN excluded.status = 'CLOSED' THEN excluded.closed_at ELSE NULL END,
            last_tx_hash = excluded.last_tx_hash,
            updated_at = excluded.updated_at`
        )
        .run(
          params.chainId,
          trader,
          asset,
          nextShares.toString(),
          nextDebtShares.toString(),
          (params.onChainReserved ?? 0n).toString(),
          nextCollateral.toString(),
          params.execPrice18.toString(),
          epoch,
          status,
          params.timestamp,
          status === "CLOSED" ? params.timestamp : null,
          txHash,
          now
        );

      this.db
        .prepare(
          `INSERT INTO position_history (
            chain_id, trader, asset, direction, position_epoch, event_type,
            shares_after, debt_shares_after, exec_price_18, block_number, timestamp, tx_hash, log_index
          ) VALUES (?, ?, ?, 'LONG', ?, 'LONG_CLOSED', ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          params.chainId,
          trader,
          asset,
          epoch,
          nextShares.toString(),
          nextDebtShares.toString(),
          params.execPrice18.toString(),
          params.blockNumber,
          params.timestamp,
          txHash,
          params.logIndex
        );
    });
    tx();
  }

  recordLiquidated(params: {
    chainId: number;
    trader: string;
    asset: string;
    isLong: boolean;
    liquidator: string;
    sharesClosed: bigint;
    execPrice18: bigint;
    badDebt: bigint;
    blockNumber: number;
    timestamp: number;
    txHash: string;
    logIndex: number;
  }) {
    const trader = params.trader.toLowerCase();
    const asset = params.asset.toLowerCase();
    const direction = params.isLong ? "LONG" : "SHORT";
    const txHash = params.txHash.toLowerCase();
    const now = Math.floor(Date.now() / 1000);

    const tx = this.db.transaction(() => {
      const res = this.db
        .prepare(
          `INSERT INTO liquidations (
            chain_id, trader, asset, direction, liquidator, shares_closed,
            exec_price_18, bad_debt_usdc, block_number, timestamp, tx_hash, log_index
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(chain_id, tx_hash, log_index) DO NOTHING`
        )
        .run(
          params.chainId,
          trader,
          asset,
          direction,
          params.liquidator.toLowerCase(),
          params.sharesClosed.toString(),
          params.execPrice18.toString(),
          params.badDebt.toString(),
          params.blockNumber,
          params.timestamp,
          txHash,
          params.logIndex
        );
      if (res.changes === 0) return;

      this.db
        .prepare(
          `UPDATE positions SET
             status = CASE WHEN shares = '0' THEN 'LIQUIDATED' ELSE status END,
             closed_at = CASE WHEN shares = '0' THEN ? ELSE closed_at END,
             updated_at = ?
           WHERE chain_id = ? AND trader = ? AND asset = ? AND direction = ?`
        )
        .run(params.timestamp, now, params.chainId, trader, asset, direction);
    });
    tx();
  }

  recordMarginAdded(params: {
    chainId: number;
    trader: string;
    asset: string;
    isLong: boolean;
    amountUsdc: bigint;
    blockNumber: number;
    timestamp: number;
    txHash: string;
    logIndex: number;
    onChainDebtShares?: bigint;
  }) {
    const trader = params.trader.toLowerCase();
    const asset = params.asset.toLowerCase();
    const direction = params.isLong ? "LONG" : "SHORT";
    const txHash = params.txHash.toLowerCase();
    const now = Math.floor(Date.now() / 1000);

    const tx = this.db.transaction(() => {
      const res = this.db
        .prepare(
          `INSERT INTO margin_history (
            chain_id, trader, asset, direction, amount_usdc, block_number, timestamp, tx_hash, log_index
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(chain_id, tx_hash, log_index) DO NOTHING`
        )
        .run(
          params.chainId,
          trader,
          asset,
          direction,
          params.amountUsdc.toString(),
          params.blockNumber,
          params.timestamp,
          txHash,
          params.logIndex
        );
      if (res.changes === 0) return;

      if (params.isLong && params.amountUsdc > 0n) {
        this.db
          .prepare(
            `INSERT INTO repayments (
              chain_id, trader, asset, source, debt_repaid_usdc, bad_debt_usdc,
              block_number, timestamp, tx_hash, log_index
            ) VALUES (?, ?, ?, 'ADD_MARGIN', ?, '0', ?, ?, ?, ?)`
          )
          .run(
            params.chainId,
            trader,
            asset,
            params.amountUsdc.toString(),
            params.blockNumber,
            params.timestamp,
            txHash,
            params.logIndex
          );
      }

      if (params.onChainDebtShares !== undefined) {
        this.db
          .prepare(
            `UPDATE positions SET debt_shares = ?, updated_at = ?
             WHERE chain_id = ? AND trader = ? AND asset = ? AND direction = ?`
          )
          .run(params.onChainDebtShares.toString(), now, params.chainId, trader, asset, direction);
      }
    });
    tx();
  }

  recordOrderCreated(params: {
    chainId: number;
    orderId: number;
    trader: string;
    asset: string;
    orderType: number;
    amount: bigint;
    leverageBps: number;
    maxSlippageBps: number;
    triggerPrice18: bigint;
    expiry: number;
    positionEpoch: number;
    blockNumber: number;
    timestamp: number;
    txHash: string;
  }) {
    const now = Math.floor(Date.now() / 1000);
    const direction = isLongOrderType(params.orderType) ? "LONG" : "SHORT";
    this.db
      .prepare(
        `INSERT INTO orders (
          chain_id, order_id, trader, asset, order_type, order_type_name, direction,
          amount, leverage_bps, max_slippage_bps, trigger_price_18, expiry, position_epoch,
          status, created_block, created_at, created_tx_hash, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?)
        ON CONFLICT(chain_id, order_id) DO UPDATE SET
          max_slippage_bps = COALESCE(NULLIF(excluded.max_slippage_bps, 0), orders.max_slippage_bps),
          position_epoch = COALESCE(NULLIF(excluded.position_epoch, 0), orders.position_epoch),
          updated_at = excluded.updated_at`
      )
      .run(
        params.chainId,
        params.orderId,
        params.trader.toLowerCase(),
        params.asset.toLowerCase(),
        params.orderType,
        orderTypeName(params.orderType),
        direction,
        params.amount.toString(),
        params.leverageBps,
        params.maxSlippageBps,
        params.triggerPrice18.toString(),
        params.expiry,
        params.positionEpoch,
        params.blockNumber,
        params.timestamp,
        params.txHash.toLowerCase(),
        now
      );
  }

  recordOrderExecuted(params: {
    chainId: number;
    orderId: number;
    trader: string;
    asset: string;
    orderType: number;
    executionKind: "LIMIT_EXECUTED" | "SL_TRIGGERED" | "TP_TRIGGERED" | "CLOSE_EXECUTED" | "CLEANED";
    requestedShares?: bigint;
    closedShares?: bigint;
    triggerRiskPrice18?: bigint;
    execPrice18: bigint;
    blockNumber: number;
    timestamp: number;
    txHash: string;
    logIndex: number;
  }) {
    const now = Math.floor(Date.now() / 1000);
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO order_executions (
            chain_id, order_id, trader, asset, order_type_name, execution_kind,
            requested_shares, closed_shares, trigger_risk_price_18, exec_price_18,
            block_number, timestamp, tx_hash, log_index
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(chain_id, tx_hash, log_index) DO NOTHING`
        )
        .run(
          params.chainId,
          params.orderId,
          params.trader.toLowerCase(),
          params.asset.toLowerCase(),
          orderTypeName(params.orderType),
          params.executionKind,
          params.requestedShares?.toString() ?? null,
          params.closedShares?.toString() ?? null,
          params.triggerRiskPrice18?.toString() ?? null,
          params.execPrice18.toString(),
          params.blockNumber,
          params.timestamp,
          params.txHash.toLowerCase(),
          params.logIndex
        );

      const newStatus = params.executionKind === "CLEANED" ? "CANCELLED" : "EXECUTED";
      this.db
        .prepare(
          `UPDATE orders SET
             status = ?,
             settled_at = ?,
             settled_tx_hash = ?,
             exec_price_18 = ?,
             updated_at = ?
           WHERE chain_id = ? AND order_id = ?`
        )
        .run(
          newStatus,
          params.timestamp,
          params.txHash.toLowerCase(),
          params.execPrice18.toString(),
          now,
          params.chainId,
          params.orderId
        );
    });
    tx();
  }

  recordOrderCancelled(params: {
    chainId: number;
    orderId: number;
    timestamp: number;
    txHash: string;
  }) {
    this.db
      .prepare(
        `UPDATE orders SET
           status = 'CANCELLED',
           settled_at = ?,
           settled_tx_hash = ?,
           updated_at = ?
         WHERE chain_id = ? AND order_id = ?`
      )
      .run(params.timestamp, params.txHash.toLowerCase(), Math.floor(Date.now() / 1000), params.chainId, params.orderId);
  }

  reconcilePositionFromChain(params: {
    chainId: number;
    trader: string;
    asset: string;
    direction: "LONG" | "SHORT";
    shares: bigint;
    debtShares: bigint;
    reservedCloseShares: bigint;
    positionEpoch: number;
  }) {
    const status = params.shares === 0n ? "CLOSED" : "OPEN";
    this.db
      .prepare(
        `UPDATE positions SET
           shares = ?,
           debt_shares = ?,
           reserved_close_shares = ?,
           position_epoch = ?,
           status = CASE WHEN ? = 'CLOSED' AND status = 'OPEN' THEN 'CLOSED' ELSE status END,
           updated_at = ?
         WHERE chain_id = ? AND trader = ? AND asset = ? AND direction = ?`
      )
      .run(
        params.shares.toString(),
        params.debtShares.toString(),
        params.reservedCloseShares.toString(),
        params.positionEpoch,
        status,
        Math.floor(Date.now() / 1000),
        params.chainId,
        params.trader.toLowerCase(),
        params.asset.toLowerCase(),
        params.direction
      );
  }

  reconcileOrderStatus(chainId: number, orderId: number, active: boolean) {
    if (active) return;
    this.db
      .prepare(
        `UPDATE orders SET
           status = CASE WHEN status = 'ACTIVE' THEN 'CANCELLED' ELSE status END,
           updated_at = ?
         WHERE chain_id = ? AND order_id = ?`
      )
      .run(Math.floor(Date.now() / 1000), chainId, orderId);
  }

  getPositions(chainId: number, filters: { status?: string; trader?: string; asset?: string; direction?: string } = {}) {
    const conds = ["chain_id = ?"];
    const args: unknown[] = [chainId];
    if (filters.status) {
      conds.push("status = ?");
      args.push(filters.status.toUpperCase());
    }
    if (filters.trader) {
      conds.push("trader = ?");
      args.push(filters.trader.toLowerCase());
    }
    if (filters.asset) {
      conds.push("asset = ?");
      args.push(filters.asset.toLowerCase());
    }
    if (filters.direction) {
      conds.push("direction = ?");
      args.push(filters.direction.toUpperCase());
    }
    return this.db
      .prepare(`SELECT * FROM positions WHERE ${conds.join(" AND ")} ORDER BY updated_at DESC`)
      .all(...args) as Array<Record<string, unknown>>;
  }

  getOrders(chainId: number, filters: { status?: string; trader?: string; asset?: string; direction?: string } = {}) {
    const conds = ["chain_id = ?"];
    const args: unknown[] = [chainId];
    if (filters.status) {
      conds.push("status = ?");
      args.push(filters.status.toUpperCase());
    }
    if (filters.trader) {
      conds.push("trader = ?");
      args.push(filters.trader.toLowerCase());
    }
    if (filters.asset) {
      conds.push("asset = ?");
      args.push(filters.asset.toLowerCase());
    }
    if (filters.direction) {
      conds.push("direction = ?");
      args.push(filters.direction.toUpperCase());
    }
    return this.db
      .prepare(`SELECT * FROM orders WHERE ${conds.join(" AND ")} ORDER BY order_id DESC`)
      .all(...args) as Array<Record<string, unknown>>;
  }

  getOrderById(chainId: number, orderId: number) {
    return this.db
      .prepare("SELECT * FROM orders WHERE chain_id = ? AND order_id = ?")
      .get(chainId, orderId) as Record<string, unknown> | undefined;
  }

  getTrades(chainId: number, filters: { trader?: string; asset?: string; limit?: number; offset?: number } = {}) {
    const conds = ["chain_id = ?"];
    const args: unknown[] = [chainId];
    if (filters.trader) {
      conds.push("trader = ?");
      args.push(filters.trader.toLowerCase());
    }
    if (filters.asset) {
      conds.push("asset = ?");
      args.push(filters.asset.toLowerCase());
    }
    args.push(filters.limit ?? 50, filters.offset ?? 0);
    return this.db
      .prepare(`SELECT * FROM trades WHERE ${conds.join(" AND ")} ORDER BY block_number DESC, log_index DESC LIMIT ? OFFSET ?`)
      .all(...args);
  }

  getLiquidations(chainId: number, limit = 50, offset = 0) {
    return this.db
      .prepare(
        `SELECT * FROM liquidations WHERE chain_id = ? ORDER BY block_number DESC, log_index DESC LIMIT ? OFFSET ?`
      )
      .all(chainId, limit, offset);
  }
}
