import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { formatEther, parseEther, type Address } from "viem";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const BACKEND_ROOT = path.resolve(__dirname, "../..");
export const REPO_ROOT = path.resolve(BACKEND_ROOT, "..");

if (!process.env.VITEST) {
  dotenv.config({ path: path.join(BACKEND_ROOT, ".env") });
}

const boolFromEnv = (defaultVal: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v === "") return defaultVal;
      return v.toLowerCase() === "true" || v === "1";
    });

const optionalAddress = z
  .string()
  .optional()
  .transform((v) => {
    if (!v || v.trim() === "") return null;
    return v.trim() as Address;
  });

const envSchema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().int().positive().default(3001),
  HOST: z.string().default("0.0.0.0"),
  LOG_LEVEL: z.string().default("info"),
  CORS_ORIGINS: z.string().default("http://localhost:5173,http://localhost:3000"),

  DATABASE_PATH: z.string().default("./data/brokex.sqlite"),

  BASE_CHAIN_ID: z.coerce.number().int().default(8453),
  BASE_RPC_URL: z.string().default("https://base-rpc.publicnode.com"),
  BASE_WS_URL: z.string().default("wss://base-rpc.publicnode.com"),

  BROKEX_VAULT_ADDRESS: optionalAddress,
  DEPLOYMENT_BLOCK: z.coerce.number().int().nonnegative().default(0),

  BROKEX_REGISTRY_ADDRESS: optionalAddress,
  BROKEX_ROUTER_ADDRESS: optionalAddress,
  BROKEX_LONG_MANAGER_ADDRESS: optionalAddress,
  BROKEX_SHORT_MANAGER_ADDRESS: optionalAddress,

  OWNER_ADDRESS: optionalAddress,
  TREASURY_ADDRESS: optionalAddress,
  KEEPER_EXECUTION_MODE: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() !== "" ? v.trim().toUpperCase() : "DIRECT"))
    .pipe(z.enum(["DIRECT", "PAYMASTER"])),
  KEEPER_SIGNER_ADDRESS: optionalAddress,
  KEEPER_SMART_ACCOUNT_ADDRESS: optionalAddress,
  KEEPER_SIGNER_PRIVATE_KEY: z.string().optional().default(""),
  KEEPER_MIN_ETH_BALANCE: z.string().default("0.0005"),
  KEEPER_LOW_ETH_BALANCE_WARNING: z.string().default("0.001"),
  KEEPER_MAX_TX_COST_ETH: z.string().default("0.0001"),
  KEEPER_MAX_DAILY_GAS_ETH: z.string().default("0.002"),
  KEEPER_TX_TIMEOUT_MS: z.coerce.number().int().positive().default(45000),

  CDP_PAYMASTER_URL: z.string().optional().default(""),
  CDP_BUNDLER_URL: z.string().optional().default(""),
  CDP_API_KEY_ID: z.string().optional().default(""),
  CDP_API_KEY_SECRET: z.string().optional().default(""),
  PAYMASTER_ENABLED: boolFromEnv(true),
  PAYMASTER_REQUIRED: boolFromEnv(true),
  PAYMASTER_MAX_GAS_LIMIT: z.coerce.bigint().default(1_500_000n),
  PAYMASTER_DAILY_BUDGET_WEI: z.coerce.bigint().default(50_000_000_000_000_000n),

  LONG_ENABLED: boolFromEnv(true),
  SHORT_ENABLED: boolFromEnv(false),
  AAVE_ENABLED: boolFromEnv(false),

  ORDER_EXECUTOR_ENABLED: boolFromEnv(true),
  LONG_LIQUIDATION_ENABLED: boolFromEnv(true),
  FIFO_KEEPER_ENABLED: boolFromEnv(true),
  BOT_DRY_RUN: boolFromEnv(true),
  BOT_EXECUTION_ENABLED: boolFromEnv(false),

  INDEXER_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(3000),
  INDEXER_RECONCILE_INTERVAL_MS: z.coerce.number().int().positive().default(30000),
  INDEXER_BATCH_SIZE: z.coerce.number().int().positive().default(2000),
  INDEXER_CONFIRMATIONS: z.coerce.number().int().nonnegative().default(2),
  ORDER_EXECUTOR_INTERVAL_MS: z.coerce.number().int().positive().default(3000),
  LIQUIDATION_BOT_INTERVAL_MS: z.coerce.number().int().positive().default(3000),
  FIFO_KEEPER_INTERVAL_MS: z.coerce.number().int().positive().default(10000),

  YAHOO_ENABLED: boolFromEnv(true),
  GECKOTERMINAL_ENABLED: boolFromEnv(true),
  DEXSCREENER_ENABLED: boolFromEnv(true),
  MARKET_DATA_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(60000),

  NEWS_ENABLED: boolFromEnv(true),
  NEWS_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(300000),
  SEC_USER_AGENT: z.string().default("BrokexTerminal/1.0 (contact@brokex.trade)"),
  AI_PROVIDER_API_KEY: z.string().optional().default(""),
  AI_PROVIDER_BASE_URL: z.string().default("https://api.openai.com/v1"),
  AI_MODEL: z.string().default("gpt-4o-mini"),
  NEWS_SEARCH_PROVIDER_API_KEY: z.string().optional().default(""),
});

export type AppConfig = ReturnType<typeof loadConfig>;

export interface TrackedAssetDefinition {
  symbol: string; // e.g. 'NVDAc'
  underlyingTicker: string; // e.g. 'NVDA'
  yahooTicker: string | null; // null for SpaceX (not publicly listed)
  companyName: string;
  isPublicEquity: boolean;
  assetAddress: Address | null;
  poolAddress: Address | null;
  chainlinkFeed: Address | null;
  assetDecimals: number;
  cik: string | null;
  searchAliases: string[];
}

export const TRACKED_ASSETS: TrackedAssetDefinition[] = [
  {
    symbol: "NVDAc",
    underlyingTicker: "NVDA",
    yahooTicker: "NVDA",
    companyName: "NVIDIA Corporation",
    isPublicEquity: true,
    assetAddress: "0xb20000000000000000000078ee7ce2fE4908108C",
    poolAddress: "0x853F5f1B92b16714Fe6CDA67CAad0856B83C7ab9",
    chainlinkFeed: "0x48D9731AF6cc55b879FE76a4Bd1A6c2C0bDaf944",
    assetDecimals: 8,
    cik: "0001045810",
    searchAliases: ["NVIDIA", "NVDA", "Jensen Huang"],
  },
  {
    symbol: "AAPLc",
    underlyingTicker: "AAPL",
    yahooTicker: "AAPL",
    companyName: "Apple Inc.",
    isPublicEquity: true,
    assetAddress: "0xb200000000000000000000C2e324d24d7eEcd1fb",
    poolAddress: "0xA3b1E3f9747065e2073722Ff4c9027d3eA4994F0",
    chainlinkFeed: "0x787f13dEa48Db0897CbCDD985de77809D837F988",
    assetDecimals: 8,
    cik: "0000320193",
    searchAliases: ["Apple", "AAPL", "Tim Cook"],
  },
  {
    symbol: "MSFTc",
    underlyingTicker: "MSFT",
    yahooTicker: "MSFT",
    companyName: "Microsoft Corporation",
    isPublicEquity: true,
    assetAddress: "0xB200000000000000000000Ab99cFa739E253872B",
    poolAddress: "0x7103eB3c9590d1281f7dc03b2A9EE27C39dF5D54",
    chainlinkFeed: "0xeB10A6c9aa7E537aEd766C08c35Dae35B321b18c",
    assetDecimals: 8,
    cik: "0000789019",
    searchAliases: ["Microsoft", "MSFT", "Satya Nadella"],
  },
  {
    symbol: "GOOGLc",
    underlyingTicker: "GOOGL",
    yahooTicker: "GOOGL",
    companyName: "Alphabet Inc.",
    isPublicEquity: true,
    assetAddress: "0xb2000000000000000000002D0BA3164cc74f58B7",
    poolAddress: "0xb1987cad1682841b4b641d50e520777ec5ab5542",
    chainlinkFeed: null,
    assetDecimals: 8,
    cik: "0001652044",
    searchAliases: ["Alphabet", "Google", "GOOGL"],
  },
  {
    symbol: "AMZNc",
    underlyingTicker: "AMZN",
    yahooTicker: "AMZN",
    companyName: "Amazon.com, Inc.",
    isPublicEquity: true,
    assetAddress: "0xb200000000000000000000d9192b6B456483C2E8",
    poolAddress: "0xd03bc8c7f2faedce2aac81bf0444aea08ea06e9b",
    chainlinkFeed: null,
    assetDecimals: 8,
    cik: "0001018724",
    searchAliases: ["Amazon", "AMZN", "AWS"],
  },
  {
    symbol: "METAc",
    underlyingTicker: "META",
    yahooTicker: "META",
    companyName: "Meta Platforms, Inc.",
    isPublicEquity: true,
    assetAddress: "0xb2000000000000000000008bC8786B856E61707C",
    poolAddress: "0xeaf57753bc382e0324a1d43f72e7027705a2273e",
    chainlinkFeed: null,
    assetDecimals: 8,
    cik: "0001326801",
    searchAliases: ["Meta Platforms", "META", "Mark Zuckerberg"],
  },
  {
    symbol: "TSLAc",
    underlyingTicker: "TSLA",
    yahooTicker: "TSLA",
    companyName: "Tesla, Inc.",
    isPublicEquity: true,
    assetAddress: "0xb2000000000000000000001e800a7f5189430cD0",
    poolAddress: "0x469337fdcc5e8f38e2e4b670b04f57865d13a7bb",
    chainlinkFeed: null,
    assetDecimals: 8,
    cik: "0001318605",
    searchAliases: ["Tesla", "TSLA", "Elon Musk"],
  },
  {
    symbol: "SPCXc",
    underlyingTicker: "SPCX",
    yahooTicker: null, // SpaceX is private / not publicly listed
    companyName: "Space Exploration Technologies Corp. (SpaceX)",
    isPublicEquity: false,
    assetAddress: null,
    poolAddress: null,
    chainlinkFeed: null,
    assetDecimals: 8,
    cik: null,
    searchAliases: ["SpaceX", "Starlink", "Starship"],
  },
];

export function loadConfig(overrides: Partial<Record<string, string>> = {}) {
  const parsed = envSchema.parse({ ...process.env, ...overrides });
  const dbPath =
    parsed.DATABASE_PATH === ":memory:" || path.isAbsolute(parsed.DATABASE_PATH)
      ? parsed.DATABASE_PATH
      : path.resolve(BACKEND_ROOT, parsed.DATABASE_PATH);

  const keeperMinEthBalanceWei = parseEther(parsed.KEEPER_MIN_ETH_BALANCE);
  const keeperLowEthBalanceWarningWei = parseEther(parsed.KEEPER_LOW_ETH_BALANCE_WARNING);
  const keeperMaxTxCostWei = parseEther(parsed.KEEPER_MAX_TX_COST_ETH);
  const keeperMaxDailyGasWei = parseEther(parsed.KEEPER_MAX_DAILY_GAS_ETH);

  if (keeperMinEthBalanceWei < 0n || keeperLowEthBalanceWarningWei < 0n || keeperMaxTxCostWei <= 0n || keeperMaxDailyGasWei <= 0n) {
    throw new Error("Invalid Keeper gas limit configuration: limits must be positive");
  }

  return {
    ...parsed,
    keeperMinEthBalanceWei,
    keeperLowEthBalanceWarningWei,
    keeperMaxTxCostWei,
    keeperMaxDailyGasWei,
    databasePath: dbPath,
    corsOriginsList: parsed.CORS_ORIGINS.split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    expectedBranch: "cleanup/final-contract-simplification",
    expectedSimplifiedCommit: "c61751cc2ada2f771a7520314c15732e5ecc3a08",
  };
}

export function getSafeConfigSummary(cfg: AppConfig) {
  return {
    nodeEnv: cfg.NODE_ENV,
    chainId: cfg.BASE_CHAIN_ID,
    deploymentBlock: cfg.DEPLOYMENT_BLOCK,
    vaultConfigured: Boolean(cfg.BROKEX_VAULT_ADDRESS),
    keeperExecutionMode: cfg.KEEPER_EXECUTION_MODE,
    keeperGasLimits: {
      minEthBalanceWei: cfg.keeperMinEthBalanceWei.toString(),
      minEthBalanceEth: formatEther(cfg.keeperMinEthBalanceWei),
      lowEthBalanceWarningWei: cfg.keeperLowEthBalanceWarningWei.toString(),
      lowEthBalanceWarningEth: formatEther(cfg.keeperLowEthBalanceWarningWei),
      maxTxCostWei: cfg.keeperMaxTxCostWei.toString(),
      maxTxCostEth: formatEther(cfg.keeperMaxTxCostWei),
      maxDailyGasWei: cfg.keeperMaxDailyGasWei.toString(),
      maxDailyGasEth: formatEther(cfg.keeperMaxDailyGasWei),
      txTimeoutMs: cfg.KEEPER_TX_TIMEOUT_MS,
    },
    featureFlags: {
      longEnabled: cfg.LONG_ENABLED,
      shortEnabled: cfg.SHORT_ENABLED,
      aaveEnabled: cfg.AAVE_ENABLED,
      orderExecutorEnabled: cfg.ORDER_EXECUTOR_ENABLED,
      longLiquidationEnabled: cfg.LONG_LIQUIDATION_ENABLED,
      fifoKeeperEnabled: cfg.FIFO_KEEPER_ENABLED,
      paymasterEnabled: cfg.PAYMASTER_ENABLED,
      paymasterRequired: cfg.PAYMASTER_REQUIRED,
      botDryRun: cfg.BOT_DRY_RUN,
      botExecutionEnabled: cfg.BOT_EXECUTION_ENABLED,
    },
    providers: {
      yahooEnabled: cfg.YAHOO_ENABLED,
      geckoTerminalEnabled: cfg.GECKOTERMINAL_ENABLED,
      dexScreenerEnabled: cfg.DEXSCREENER_ENABLED,
      newsEnabled: cfg.NEWS_ENABLED,
      paymasterConfigured: Boolean(cfg.CDP_PAYMASTER_URL),
      bundlerConfigured: Boolean(cfg.CDP_BUNDLER_URL || cfg.CDP_PAYMASTER_URL),
      aiConfigured: Boolean(cfg.AI_PROVIDER_API_KEY),
    },
  };
}
