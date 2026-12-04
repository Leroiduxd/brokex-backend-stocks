import { loadConfig } from "../src/config/index.js";
import { createLogger } from "../src/utils/logger.js";
import { createBlockchainClients } from "../src/blockchain/clients/index.js";
import { discoverProtocol } from "../src/blockchain/discovery/index.js";

async function main() {
  const cfg = loadConfig();
  const logger = createLogger(cfg.LOG_LEVEL);
  const clients = createBlockchainClients(cfg, logger);

  try {
    const protocol = await discoverProtocol(clients.httpClient, cfg, logger);
    console.log(JSON.stringify(protocol, null, 2));
  } finally {
    await clients.close();
  }
  process.exit(0);
}

main().catch((err) => {
  console.error("Discovery failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
