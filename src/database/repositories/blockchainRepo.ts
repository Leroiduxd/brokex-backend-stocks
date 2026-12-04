import type { SqliteDb } from "../index.js";
import { stringifyWithBigInt } from "../../utils/math.js";
import type { DiscoveredProtocol } from "../../blockchain/discovery/index.js";

export interface ChainEventInsert {
  chainId: number;
  txHash: string;
  logIndex: number;
  blockNumber: number;
  blockHash: string;
  txIndex: number;
  blockTimestamp: number;
  contractName: string;
  contractAddress: string;
  eventName: string;
  topicsJson: string;
  dataHex: string;
  decodedArgsJson: string;
}

export class BlockchainRepository {
  constructor(private readonly db: SqliteDb) {}

  upsertBlock(params: {
    chainId: number;
    blockNumber: number;
    blockHash: string;
    parentHash: string;
    timestamp: number;
  }) {
    this.db
      .prepare(
        `INSERT INTO blocks (chain_id, block_number, block_hash, parent_hash, timestamp, indexed_at, is_canonical)
         VALUES (@chainId, @blockNumber, @blockHash, @parentHash, @timestamp, @indexedAt, 1)
         ON CONFLICT(chain_id, block_number) DO UPDATE SET
           block_hash = excluded.block_hash,
           parent_hash = excluded.parent_hash,
           timestamp = excluded.timestamp,
           indexed_at = excluded.indexed_at,
           is_canonical = 1`
      )
      .run({
        ...params,
        indexedAt: Math.floor(Date.now() / 1000),
      });
  }

  getBlockHash(chainId: number, blockNumber: number): string | null {
    const row = this.db
      .prepare("SELECT block_hash FROM blocks WHERE chain_id = ? AND block_number = ? AND is_canonical = 1")
      .get(chainId, blockNumber) as { block_hash: string } | undefined;
    return row?.block_hash ?? null;
  }

  insertChainEvent(ev: ChainEventInsert): boolean {
    const res = this.db
      .prepare(
        `INSERT INTO chain_events (
          chain_id, tx_hash, log_index, block_number, block_hash, tx_index,
          block_timestamp, contract_name, contract_address, event_name,
          topics_json, data_hex, decoded_args_json, processed, removed, created_at
        ) VALUES (
          @chainId, @txHash, @logIndex, @blockNumber, @blockHash, @txIndex,
          @blockTimestamp, @contractName, @contractAddress, @eventName,
          @topicsJson, @dataHex, @decodedArgsJson, 1, 0, @createdAt
        )
        ON CONFLICT(chain_id, tx_hash, log_index) DO NOTHING`
      )
      .run({
        ...ev,
        txHash: ev.txHash.toLowerCase(),
        contractAddress: ev.contractAddress.toLowerCase(),
        createdAt: Math.floor(Date.now() / 1000),
      });
    return res.changes > 0;
  }

  getIndexerState(chainId: number) {
    return this.db.prepare("SELECT * FROM indexer_state WHERE chain_id = ?").get(chainId) as
      | {
          chain_id: number;
          last_indexed_block: number;
          last_confirmed_block: number;
          last_block_hash: string | null;
          head_block: number;
          backfill_completed: number;
          ws_connected: number;
          last_sync_at: number;
          last_error: string | null;
        }
      | undefined;
  }

  upsertIndexerState(params: {
    chainId: number;
    lastIndexedBlock: number;
    lastConfirmedBlock: number;
    lastBlockHash: string | null;
    headBlock: number;
    backfillCompleted: boolean;
    wsConnected: boolean;
    lastError?: string | null;
  }) {
    this.db
      .prepare(
        `INSERT INTO indexer_state (
          chain_id, last_indexed_block, last_confirmed_block, last_block_hash,
          head_block, backfill_completed, ws_connected, last_sync_at, last_error
        ) VALUES (
          @chainId, @lastIndexedBlock, @lastConfirmedBlock, @lastBlockHash,
          @headBlock, @backfillCompleted, @wsConnected, @lastSyncAt, @lastError
        )
        ON CONFLICT(chain_id) DO UPDATE SET
          last_indexed_block = excluded.last_indexed_block,
          last_confirmed_block = excluded.last_confirmed_block,
          last_block_hash = COALESCE(excluded.last_block_hash, indexer_state.last_block_hash),
          head_block = excluded.head_block,
          backfill_completed = excluded.backfill_completed,
          ws_connected = excluded.ws_connected,
          last_sync_at = excluded.last_sync_at,
          last_error = excluded.last_error`
      )
      .run({
        chainId: params.chainId,
        lastIndexedBlock: params.lastIndexedBlock,
        lastConfirmedBlock: params.lastConfirmedBlock,
        lastBlockHash: params.lastBlockHash,
        headBlock: params.headBlock,
        backfillCompleted: params.backfillCompleted ? 1 : 0,
        wsConnected: params.wsConnected ? 1 : 0,
        lastSyncAt: Math.floor(Date.now() / 1000),
        lastError: params.lastError ?? null,
      });
  }

  recordSyncCheckpoint(params: {
    chainId: number;
    checkpointType: "backfill" | "live" | "reconcile" | "reorg";
    fromBlock: number;
    toBlock: number;
    eventsCount: number;
    status: "success" | "failed";
    details?: string;
  }) {
    this.db
      .prepare(
        `INSERT INTO sync_checkpoints (chain_id, checkpoint_type, from_block, to_block, events_count, status, details, created_at)
         VALUES (@chainId, @checkpointType, @fromBlock, @toBlock, @eventsCount, @status, @details, @createdAt)`
      )
      .run({
        ...params,
        details: params.details ?? null,
        createdAt: Math.floor(Date.now() / 1000),
      });
  }

  rollbackFromBlock(chainId: number, fromBlock: number) {
    const tx = this.db.transaction(() => {
      this.db
        .prepare("UPDATE blocks SET is_canonical = 0 WHERE chain_id = ? AND block_number >= ?")
        .run(chainId, fromBlock);
      this.db
        .prepare("UPDATE chain_events SET removed = 1 WHERE chain_id = ? AND block_number >= ?")
        .run(chainId, fromBlock);
      // Remove derived event records from reorged blocks so backfill cleanly replays canonical logs
      this.db.prepare("DELETE FROM trades WHERE chain_id = ? AND block_number >= ?").run(chainId, fromBlock);
      this.db.prepare("DELETE FROM liquidations WHERE chain_id = ? AND block_number >= ?").run(chainId, fromBlock);
      this.db.prepare("DELETE FROM margin_history WHERE chain_id = ? AND block_number >= ?").run(chainId, fromBlock);
      this.db.prepare("DELETE FROM repayments WHERE chain_id = ? AND block_number >= ?").run(chainId, fromBlock);
      this.db.prepare("DELETE FROM order_executions WHERE chain_id = ? AND block_number >= ?").run(chainId, fromBlock);
      this.db.prepare("DELETE FROM vault_operations WHERE chain_id = ? AND block_number >= ?").run(chainId, fromBlock);
      this.db.prepare("DELETE FROM fifo_events WHERE chain_id = ? AND block_number >= ?").run(chainId, fromBlock);
      this.db.prepare("DELETE FROM fifo_payment_history WHERE chain_id = ? AND block_number >= ?").run(chainId, fromBlock);
      this.db.prepare("DELETE FROM lp_transfer_history WHERE chain_id = ? AND block_number >= ?").run(chainId, fromBlock);
      this.db.prepare("DELETE FROM position_history WHERE chain_id = ? AND block_number >= ?").run(chainId, fromBlock);
      this.db.prepare("DELETE FROM orders WHERE chain_id = ? AND created_block >= ?").run(chainId, fromBlock);
      this.db.prepare("DELETE FROM fifo_requests WHERE chain_id = ? AND created_block >= ?").run(chainId, fromBlock);
    });
    tx();
  }

  saveDiscoveredProtocol(protocol: DiscoveredProtocol, abiHashes: Record<string, string>) {
    const now = Math.floor(Date.now() / 1000);
    const stmt = this.db.prepare(`
      INSERT INTO contract_registry (
        chain_id, contract_name, address, abi_hash, source_commit,
        deployment_block, discovered_via, verified_bytecode, updated_at
      ) VALUES (
        @chainId, @contractName, @address, @abiHash, @sourceCommit,
        @deploymentBlock, @discoveredVia, 1, @updatedAt
      )
      ON CONFLICT(chain_id, contract_name) DO UPDATE SET
        address = excluded.address,
        abi_hash = excluded.abi_hash,
        source_commit = excluded.source_commit,
        deployment_block = excluded.deployment_block,
        discovered_via = excluded.discovered_via,
        verified_bytecode = 1,
        updated_at = excluded.updated_at
    `);

    const entries: Array<[string, string, string]> = [
      ["BrokexVault", protocol.contracts.vault, "env:BROKEX_VAULT_ADDRESS"],
      ["BrokexRegistry", protocol.contracts.registry, "BrokexVault.registry()"],
      ["BrokexRouter", protocol.contracts.router, "BrokexRegistry.router()"],
      ["LongManager", protocol.contracts.longManager, "BrokexRegistry.longManager()"],
      ["ShortManager", protocol.contracts.shortManager, "BrokexRegistry.shortManager()"],
      ["USDC", protocol.contracts.usdc, "BrokexRegistry.usdc()"],
    ];

    const tx = this.db.transaction(() => {
      for (const [name, addr, via] of entries) {
        stmt.run({
          chainId: protocol.chainId,
          contractName: name,
          address: addr.toLowerCase(),
          abiHash: abiHashes[name] ?? null,
          sourceCommit: protocol.manifestCommit,
          deploymentBlock: protocol.deploymentBlock,
          discoveredVia: via,
          updatedAt: now,
        });
      }

      this.db
        .prepare(
          `INSERT INTO contract_config_history (chain_id, config_type, asset_address, config_json, recorded_at)
           VALUES (?, 'protocol', NULL, ?, ?)`
        )
        .run(protocol.chainId, stringifyWithBigInt(protocol.protocolState), now);

      for (const a of protocol.assets) {
        this.db
          .prepare(
            `UPDATE asset_metadata SET
               asset_address = ?,
               pool_address = ?,
               chainlink_feed = ?,
               asset_decimals = ?,
               brokex_registered = 1,
               brokex_active = ?,
               brokex_long_enabled = ?,
               brokex_short_enabled = ?,
               updated_at = ?
             WHERE LOWER(asset_address) = LOWER(?) OR symbol = ?`
          )
          .run(
            a.address,
            a.pool,
            a.chainlinkFeed,
            a.assetDecimals,
            a.active ? 1 : 0,
            a.active ? 1 : 0,
            a.shortEnabled ? 1 : 0,
            now,
            a.address,
            a.symbol
          );

        this.db
          .prepare(
            `INSERT INTO contract_config_history (chain_id, config_type, asset_address, config_json, recorded_at)
             VALUES (?, 'asset', ?, ?, ?)`
          )
          .run(protocol.chainId, a.address.toLowerCase(), stringifyWithBigInt(a), now);
      }
    });
    tx();
  }

  getRecentEvents(limit = 50, offset = 0) {
    return this.db
      .prepare(
        `SELECT * FROM chain_events WHERE removed = 0
         ORDER BY block_number DESC, log_index DESC LIMIT ? OFFSET ?`
      )
      .all(limit, offset);
  }

  getDiscoveredContracts(chainId: number) {
    return this.db
      .prepare("SELECT * FROM contract_registry WHERE chain_id = ? ORDER BY contract_name ASC")
      .all(chainId);
  }
}
