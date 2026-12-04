import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TRACKED_ASSETS } from "../config/index.js";
import type { Logger } from "../utils/logger.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MIGRATIONS_DIR = path.join(__dirname, "migrations");

export type SqliteDb = Database.Database;

export function openDatabase(dbPath: string, logger?: Logger): SqliteDb {
  const dir = path.dirname(dbPath);
  if (dbPath !== ":memory:") {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("synchronous = NORMAL");
  db.pragma("busy_timeout = 5000");

  runMigrations(db, logger);
  seedAssetMetadata(db);
  return db;
}

export function runMigrations(db: SqliteDb, logger?: Logger): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `);

  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  const appliedRows = db.prepare("SELECT version FROM schema_migrations").all() as Array<{ version: number }>;
  const applied = new Set(appliedRows.map((r) => r.version));

  for (const file of files) {
    const match = /^(\d+)_(.+)\.sql$/.exec(file);
    if (!match) continue;
    const version = Number(match[1]);
    const name = match[2];
    if (applied.has(version)) continue;

    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
    const run = db.transaction(() => {
      db.exec(sql);
      db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
        version,
        name,
        Math.floor(Date.now() / 1000)
      );
    });
    run();
    logger?.info({ version, name }, "Applied SQLite migration");
  }
}

export function seedAssetMetadata(db: SqliteDb): void {
  const stmt = db.prepare(`
    INSERT INTO asset_metadata (
      symbol, underlying_ticker, company_name, is_public_equity,
      asset_address, pool_address, chainlink_feed, asset_decimals,
      brokex_registered, brokex_active, brokex_long_enabled, brokex_short_enabled,
      cik, metadata_json, updated_at
    ) VALUES (
      @symbol, @underlyingTicker, @companyName, @isPublicEquity,
      @assetAddress, @poolAddress, @chainlinkFeed, @assetDecimals,
      0, 0, 0, 0,
      @cik, @metadataJson, @updatedAt
    )
    ON CONFLICT(symbol) DO UPDATE SET
      underlying_ticker = excluded.underlying_ticker,
      company_name = excluded.company_name,
      is_public_equity = excluded.is_public_equity,
      asset_address = COALESCE(asset_metadata.asset_address, excluded.asset_address),
      pool_address = COALESCE(asset_metadata.pool_address, excluded.pool_address),
      chainlink_feed = COALESCE(asset_metadata.chainlink_feed, excluded.chainlink_feed),
      cik = excluded.cik,
      metadata_json = excluded.metadata_json,
      updated_at = excluded.updated_at
  `);

  const now = Math.floor(Date.now() / 1000);
  const tx = db.transaction(() => {
    for (const asset of TRACKED_ASSETS) {
      stmt.run({
        symbol: asset.symbol,
        underlyingTicker: asset.underlyingTicker,
        companyName: asset.companyName,
        isPublicEquity: asset.isPublicEquity ? 1 : 0,
        assetAddress: asset.assetAddress,
        poolAddress: asset.poolAddress,
        chainlinkFeed: asset.chainlinkFeed,
        assetDecimals: asset.assetDecimals,
        cik: asset.cik,
        metadataJson: JSON.stringify({
          yahooTicker: asset.yahooTicker,
          searchAliases: asset.searchAliases,
        }),
        updatedAt: now,
      });
    }
  });
  tx();
}

export function checkDatabaseHealth(db: SqliteDb): { ok: boolean; journalMode: string; error?: string } {
  try {
    db.prepare("SELECT 1").get();
    const row = db.pragma("journal_mode", { simple: true }) as string;
    return { ok: true, journalMode: String(row) };
  } catch (err) {
    return {
      ok: false,
      journalMode: "unknown",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
