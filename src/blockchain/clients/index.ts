import { createPublicClient, http, webSocket, type PublicClient, type Transport } from "viem";
import { base } from "viem/chains";
import type { AppConfig } from "../../config/index.js";
import type { Logger } from "../../utils/logger.js";

export interface BlockchainClients {
  chainId: number;
  httpClient: PublicClient;
  wsClient: PublicClient | null;
  getChainHeadBlock: () => Promise<bigint>;
  checkRpcHealth: () => Promise<{ ok: boolean; latencyMs: number; blockNumber?: number; error?: string }>;
  checkWsHealth: () => Promise<{ ok: boolean; latencyMs: number; blockNumber?: number; error?: string }>;
  close: () => Promise<void>;
}

export function createBlockchainClients(cfg: AppConfig, logger: Logger): BlockchainClients {
  const chain =
    cfg.BASE_CHAIN_ID === 8453
      ? base
      : {
          ...base,
          id: cfg.BASE_CHAIN_ID,
          name: `Base (${cfg.BASE_CHAIN_ID})`,
        };

  const httpClient = createPublicClient({
    chain,
    cacheTime: 0,
    transport: http(cfg.BASE_RPC_URL, {
      retryCount: 3,
      retryDelay: 500,
      timeout: 15_000,
    }),
  }) as PublicClient;

  let wsClient: PublicClient | null = null;
  if (cfg.BASE_WS_URL && (cfg.BASE_WS_URL.startsWith("ws://") || cfg.BASE_WS_URL.startsWith("wss://"))) {
    try {
      const wsTransport: Transport = webSocket(cfg.BASE_WS_URL, {
        reconnect: { attempts: 10, delay: 2000 },
        retryCount: 3,
        timeout: 15_000,
      });
      wsClient = createPublicClient({ chain, transport: wsTransport }) as PublicClient;
    } catch (err) {
      logger.warn({ err }, "Failed to initialize WebSocket client; HTTP polling fallback will be used");
      wsClient = null;
    }
  }

  return {
    chainId: cfg.BASE_CHAIN_ID,
    httpClient,
    wsClient,
    async getChainHeadBlock() {
      return httpClient.getBlockNumber();
    },
    async checkRpcHealth() {
      const start = Date.now();
      try {
        const blockNumber = await httpClient.getBlockNumber();
        return { ok: true, latencyMs: Date.now() - start, blockNumber: Number(blockNumber) };
      } catch (err) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
    async checkWsHealth() {
      if (!wsClient) {
        return { ok: false, latencyMs: 0, error: "WebSocket URL not configured" };
      }
      const start = Date.now();
      try {
        const blockNumber = await wsClient.getBlockNumber();
        return { ok: true, latencyMs: Date.now() - start, blockNumber: Number(blockNumber) };
      } catch (err) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
    async close() {
      // Do not lazily trigger t.getSocket() if WS was never opened
      try {
        const t = wsClient?.transport as { value?: { close?: () => void } } | undefined;
        t?.value?.close?.();
      } catch {
        // ignore close error
      }
    },
  };
}
