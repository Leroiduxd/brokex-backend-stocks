import type { PublicClient } from "viem";
import type { DiscoveredProtocol } from "../../blockchain/discovery/index.js";
import type { Repositories } from "../../database/repositories/index.js";
import type { Logger } from "../../utils/logger.js";
import type { EventProcessor } from "../backfill/index.js";

export async function runHistoricalBackfill(params: {
  client: PublicClient;
  protocol: DiscoveredProtocol;
  repos: Repositories;
  processor: EventProcessor;
  batchSize: number;
  confirmations: number;
  logger: Logger;
}): Promise<{ fromBlock: number; toBlock: number; eventsIndexed: number }> {
  const { client, protocol, repos, processor, batchSize, confirmations, logger } = params;
  const chainId = protocol.chainId;

  const head = Number(await client.getBlockNumber());
  const safeHead = Math.max(0, head - confirmations);
  const state = repos.blockchain.getIndexerState(chainId);

  const startBlock = state
    ? Math.max(protocol.deploymentBlock, state.last_indexed_block + 1)
    : protocol.deploymentBlock;

  if (startBlock > safeHead) {
    repos.blockchain.upsertIndexerState({
      chainId,
      lastIndexedBlock: state?.last_indexed_block ?? safeHead,
      lastConfirmedBlock: safeHead,
      lastBlockHash: state?.last_block_hash ?? null,
      headBlock: head,
      backfillCompleted: true,
      wsConnected: Boolean(state?.ws_connected),
      lastError: null,
    });
    return { fromBlock: startBlock, toBlock: safeHead, eventsIndexed: 0 };
  }

  let totalEvents = 0;
  let cursor = startBlock;

  while (cursor <= safeHead) {
    const end = Math.min(safeHead, cursor + batchSize - 1);
    try {
      const count = await processor.fetchAndProcessRange(cursor, end, false);
      totalEvents += count;

      const block = await client.getBlock({ blockNumber: BigInt(end) });
      repos.blockchain.upsertBlock({
        chainId,
        blockNumber: end,
        blockHash: block.hash,
        parentHash: block.parentHash,
        timestamp: Number(block.timestamp),
      });
      repos.blockchain.upsertIndexerState({
        chainId,
        lastIndexedBlock: end,
        lastConfirmedBlock: end,
        lastBlockHash: block.hash,
        headBlock: head,
        backfillCompleted: end >= safeHead,
        wsConnected: false,
        lastError: null,
      });
      repos.blockchain.recordSyncCheckpoint({
        chainId,
        checkpointType: "backfill",
        fromBlock: cursor,
        toBlock: end,
        eventsCount: count,
        status: "success",
      });
      cursor = end + 1;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      repos.blockchain.recordSyncCheckpoint({
        chainId,
        checkpointType: "backfill",
        fromBlock: cursor,
        toBlock: end,
        eventsCount: 0,
        status: "failed",
        details: msg,
      });
      logger.error({ cursor, end, err: msg }, "Backfill batch failed");
      throw err;
    }
  }

  logger.info({ startBlock, safeHead, totalEvents }, "Historical backfill completed");
  return { fromBlock: startBlock, toBlock: safeHead, eventsIndexed: totalEvents };
}

export async function detectAndHandleReorg(params: {
  client: PublicClient;
  protocol: DiscoveredProtocol;
  repos: Repositories;
  logger: Logger;
}): Promise<number | null> {
  const { client, protocol, repos, logger } = params;
  const state = repos.blockchain.getIndexerState(protocol.chainId);
  if (!state || !state.last_block_hash || state.last_indexed_block <= protocol.deploymentBlock) {
    return null;
  }

  const checkBlock = state.last_indexed_block;
  const storedHash = repos.blockchain.getBlockHash(protocol.chainId, checkBlock);
  if (!storedHash) return null;

  const chainBlock = await client.getBlock({ blockNumber: BigInt(checkBlock) });
  if (chainBlock.hash.toLowerCase() === storedHash.toLowerCase()) {
    return null;
  }

  // Walk backwards up to 32 blocks to find the common ancestor
  let forkBlock = checkBlock;
  for (let i = 1; i <= 32 && checkBlock - i >= protocol.deploymentBlock; i++) {
    const candidate = checkBlock - i;
    const localHash = repos.blockchain.getBlockHash(protocol.chainId, candidate);
    if (!localHash) break;
    const remote = await client.getBlock({ blockNumber: BigInt(candidate) });
    if (remote.hash.toLowerCase() === localHash.toLowerCase()) {
      forkBlock = candidate + 1;
      break;
    }
    forkBlock = candidate;
  }

  logger.warn({ checkBlock, forkBlock }, "Blockchain reorganization detected; rolling back derived state");
  repos.blockchain.rollbackFromBlock(protocol.chainId, forkBlock);
  repos.blockchain.recordSyncCheckpoint({
    chainId: protocol.chainId,
    checkpointType: "reorg",
    fromBlock: forkBlock,
    toBlock: checkBlock,
    eventsCount: 0,
    status: "success",
    details: `Rolled back from block ${forkBlock} due to hash mismatch at ${checkBlock}`,
  });

  const safePrev = Math.max(protocol.deploymentBlock - 1, forkBlock - 1);
  repos.blockchain.upsertIndexerState({
    chainId: protocol.chainId,
    lastIndexedBlock: safePrev,
    lastConfirmedBlock: safePrev,
    lastBlockHash: null,
    headBlock: state.head_block,
    backfillCompleted: false,
    wsConnected: Boolean(state.ws_connected),
    lastError: null,
  });

  return forkBlock;
}
