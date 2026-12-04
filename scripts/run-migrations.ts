import { loadConfig } from "../src/config/index.js";
import { createLogger } from "../src/utils/logger.js";
import { openDatabase } from "../src/database/index.js";

const cfg = loadConfig();
const logger = createLogger(cfg.LOG_LEVEL);
const db = openDatabase(cfg.databasePath, logger);
db.close();
logger.info({ path: cfg.databasePath }, "Database migrations completed successfully");
