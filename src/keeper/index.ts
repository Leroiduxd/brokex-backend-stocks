import type { PublicClient } from "viem";
import type { DiscoveredProtocol } from "../blockchain/discovery/index.js";
import type { AppConfig } from "../config/index.js";
import type { Repositories } from "../database/repositories/index.js";
import type { Logger } from "../utils/logger.js";
import type { RealtimeEventBus } from "../websocket/index.js";
import { DirectTransactionExecutor } from "./direct-executor.js";
import { PaymasterTransactionExecutor } from "./paymaster-executor.js";
import type { KeeperTransactionExecutor } from "./types.js";

export * from "./types.js";
export * from "./policy.js";
export { DirectTransactionExecutor } from "./direct-executor.js";
export { PaymasterTransactionExecutor } from "./paymaster-executor.js";

export async function createKeeperExecutor(params: {
  publicClient: PublicClient;
  cfg: AppConfig;
  protocol: DiscoveredProtocol;
  repos: Repositories;
  bus: RealtimeEventBus;
  logger: Logger;
}): Promise<KeeperTransactionExecutor> {
  if (params.cfg.KEEPER_EXECUTION_MODE === "PAYMASTER") {
    return PaymasterTransactionExecutor.create(params);
  }
  return DirectTransactionExecutor.create(params);
}
