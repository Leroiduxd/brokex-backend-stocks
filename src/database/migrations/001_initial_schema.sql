-- Brokex V1 Backend SQLite Schema (WAL Mode, exact integer string representation for uint128/uint256)

-- ============================================================================
-- MIGRATION TRACKING
-- ============================================================================
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at INTEGER NOT NULL
);

-- ============================================================================
-- 1. BLOCKCHAIN TABLES
-- ============================================================================
CREATE TABLE IF NOT EXISTS blocks (
  chain_id INTEGER NOT NULL,
  block_number INTEGER NOT NULL,
  block_hash TEXT NOT NULL,
  parent_hash TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  indexed_at INTEGER NOT NULL,
  is_canonical INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (chain_id, block_number)
);
CREATE INDEX IF NOT EXISTS idx_blocks_hash ON blocks(block_hash);

CREATE TABLE IF NOT EXISTS chain_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  block_number INTEGER NOT NULL,
  block_hash TEXT NOT NULL,
  tx_index INTEGER NOT NULL DEFAULT 0,
  block_timestamp INTEGER NOT NULL,
  contract_name TEXT NOT NULL,
  contract_address TEXT NOT NULL,
  event_name TEXT NOT NULL,
  topics_json TEXT NOT NULL,
  data_hex TEXT NOT NULL,
  decoded_args_json TEXT NOT NULL,
  processed INTEGER NOT NULL DEFAULT 0,
  removed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE (chain_id, tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS idx_chain_events_block ON chain_events(chain_id, block_number);
CREATE INDEX IF NOT EXISTS idx_chain_events_name ON chain_events(event_name, block_number);
CREATE INDEX IF NOT EXISTS idx_chain_events_contract ON chain_events(contract_address, block_number);

CREATE TABLE IF NOT EXISTS indexer_state (
  chain_id INTEGER PRIMARY KEY,
  last_indexed_block INTEGER NOT NULL,
  last_confirmed_block INTEGER NOT NULL,
  last_block_hash TEXT,
  head_block INTEGER NOT NULL DEFAULT 0,
  backfill_completed INTEGER NOT NULL DEFAULT 0,
  ws_connected INTEGER NOT NULL DEFAULT 0,
  last_sync_at INTEGER NOT NULL,
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS sync_checkpoints (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  checkpoint_type TEXT NOT NULL, -- 'backfill' | 'live' | 'reconcile' | 'reorg'
  from_block INTEGER NOT NULL,
  to_block INTEGER NOT NULL,
  events_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL, -- 'success' | 'failed'
  details TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS contract_registry (
  chain_id INTEGER NOT NULL,
  contract_name TEXT NOT NULL,
  address TEXT NOT NULL,
  abi_hash TEXT,
  source_commit TEXT,
  deployment_block INTEGER,
  discovered_via TEXT NOT NULL,
  verified_bytecode INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (chain_id, contract_name)
);

CREATE TABLE IF NOT EXISTS contract_config_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  config_type TEXT NOT NULL, -- 'protocol' | 'fees' | 'long_rate' | 'asset' | 'aave'
  asset_address TEXT,
  block_number INTEGER,
  tx_hash TEXT,
  config_json TEXT NOT NULL,
  recorded_at INTEGER NOT NULL
);

-- ============================================================================
-- 2. VAULT TABLES (all financial amounts stored as exact integer strings)
-- ============================================================================
CREATE TABLE IF NOT EXISTS vault_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  block_number INTEGER NOT NULL,
  timestamp INTEGER NOT NULL,
  total_assets_usdc TEXT NOT NULL,          -- BrokexVault.totalAssets() (exact 6 dec)
  total_supply_shares TEXT NOT NULL,        -- BrokexVault.totalSupply() (exact 9 dec)
  lp_price_usdc_18 TEXT NOT NULL,           -- convertToAssets(1e9) scaled or exact 1e18
  idle_usdc TEXT NOT NULL,                  -- vaultGrossAssetsWithoutLongDebt - aaveSupplied
  aave_supplied_usdc TEXT NOT NULL,         -- 0 while Aave disabled
  outstanding_long_debt_usdc TEXT NOT NULL, -- LongManager.totalLongDebtUsdc()
  long_debt_index_ray TEXT NOT NULL,        -- LongManager.longDebtIndex()
  total_long_debt_shares TEXT NOT NULL,
  total_queued_shares TEXT NOT NULL,
  queued_withdrawal_assets_usdc TEXT NOT NULL,
  available_liquidity_usdc TEXT NOT NULL,
  total_unclaimed_usdc TEXT NOT NULL,
  utilization_bps INTEGER NOT NULL,
  long_apr_bps INTEGER NOT NULL,
  brokex_accrued_revenue_usdc TEXT NOT NULL,
  aave_enabled INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_vault_snapshots_ts ON vault_snapshots(timestamp DESC);

CREATE TABLE IF NOT EXISTS vault_operations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  block_number INTEGER NOT NULL,
  timestamp INTEGER NOT NULL,
  operation_type TEXT NOT NULL, -- 'DEPOSIT' | 'WITHDRAW' | 'BORROW_LONG' | 'SHORT_BACKSTOP' | 'AAVE_DEPOSIT' | 'AAVE_WITHDRAW'
  sender TEXT,
  owner TEXT,
  receiver TEXT,
  assets_usdc TEXT NOT NULL,
  shares TEXT NOT NULL,
  UNIQUE (chain_id, tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS idx_vault_ops_owner ON vault_operations(owner, timestamp DESC);

CREATE TABLE IF NOT EXISTS vault_metrics_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  bucket_ts INTEGER NOT NULL,
  interval_label TEXT NOT NULL, -- '1h' | '1d'
  total_assets_usdc TEXT NOT NULL,
  total_supply_shares TEXT NOT NULL,
  available_liquidity_usdc TEXT NOT NULL,
  outstanding_long_debt_usdc TEXT NOT NULL,
  utilization_bps INTEGER NOT NULL,
  long_apr_bps INTEGER NOT NULL,
  cumulative_lp_fees_usdc TEXT NOT NULL DEFAULT '0',
  cumulative_brokex_fees_usdc TEXT NOT NULL DEFAULT '0',
  UNIQUE (chain_id, interval_label, bucket_ts)
);

CREATE TABLE IF NOT EXISTS lp_price_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  block_number INTEGER NOT NULL,
  timestamp INTEGER NOT NULL,
  lp_price_18 TEXT NOT NULL,
  total_assets_usdc TEXT NOT NULL,
  total_supply_shares TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lp_price_ts ON lp_price_history(timestamp DESC);

CREATE TABLE IF NOT EXISTS liquidity_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  block_number INTEGER NOT NULL,
  timestamp INTEGER NOT NULL,
  idle_usdc TEXT NOT NULL,
  aave_supplied_usdc TEXT NOT NULL,
  reserved_fifo_usdc TEXT NOT NULL,
  available_for_longs_usdc TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS yield_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  block_number INTEGER NOT NULL,
  timestamp INTEGER NOT NULL,
  long_apr_bps INTEGER NOT NULL,
  long_debt_index_ray TEXT NOT NULL,
  aave_supply_apy_bps INTEGER NOT NULL DEFAULT 0, -- read-only / 0 while Aave disabled
  note TEXT
);

-- ============================================================================
-- 3. FIFO WITHDRAWAL TABLES
-- ============================================================================
CREATE TABLE IF NOT EXISTS fifo_requests (
  chain_id INTEGER NOT NULL,
  request_id INTEGER NOT NULL,
  owner TEXT NOT NULL,
  requested_shares TEXT NOT NULL,
  shares_remaining TEXT NOT NULL,
  assets_paid_usdc TEXT NOT NULL DEFAULT '0',
  status TEXT NOT NULL, -- 'PENDING' | 'PARTIALLY_FILLED' | 'COMPLETED'
  requested_at INTEGER NOT NULL,
  created_block INTEGER NOT NULL,
  created_tx_hash TEXT NOT NULL,
  completed_at INTEGER,
  completed_tx_hash TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (chain_id, request_id)
);
CREATE INDEX IF NOT EXISTS idx_fifo_owner ON fifo_requests(owner, request_id);
CREATE INDEX IF NOT EXISTS idx_fifo_status ON fifo_requests(status, request_id);

CREATE TABLE IF NOT EXISTS fifo_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  request_id INTEGER NOT NULL,
  event_type TEXT NOT NULL, -- 'REQUESTED' | 'PARTIAL_PAID' | 'COMPLETED'
  owner TEXT NOT NULL,
  shares_delta TEXT NOT NULL,
  assets_paid_usdc TEXT NOT NULL,
  block_number INTEGER NOT NULL,
  timestamp INTEGER NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  UNIQUE (chain_id, tx_hash, log_index)
);

CREATE TABLE IF NOT EXISTS fifo_payment_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  request_id INTEGER NOT NULL,
  owner TEXT NOT NULL,
  shares_burned TEXT NOT NULL,
  assets_paid_usdc TEXT NOT NULL,
  completed INTEGER NOT NULL,
  block_number INTEGER NOT NULL,
  timestamp INTEGER NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  UNIQUE (chain_id, tx_hash, log_index)
);

-- ============================================================================
-- 4. TRADING TABLES
-- ============================================================================
CREATE TABLE IF NOT EXISTS trades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  block_number INTEGER NOT NULL,
  timestamp INTEGER NOT NULL,
  trader TEXT NOT NULL,
  asset TEXT NOT NULL,
  direction TEXT NOT NULL, -- 'LONG' | 'SHORT'
  action TEXT NOT NULL,    -- 'OPEN' | 'INCREASE' | 'CLOSE' | 'LIQUIDATION' | 'ADD_MARGIN'
  margin_usdc TEXT NOT NULL DEFAULT '0',
  borrowed_usdc TEXT NOT NULL DEFAULT '0',
  shares TEXT NOT NULL DEFAULT '0',
  usdc_proceeds TEXT NOT NULL DEFAULT '0',
  debt_repaid_usdc TEXT NOT NULL DEFAULT '0',
  bad_debt_usdc TEXT NOT NULL DEFAULT '0',
  fee_usdc TEXT NOT NULL DEFAULT '0',
  trader_payout_usdc TEXT NOT NULL DEFAULT '0',
  exec_price_18 TEXT NOT NULL DEFAULT '0',
  leverage_bps INTEGER NOT NULL DEFAULT 0,
  realized_pnl_usdc TEXT NOT NULL DEFAULT '0',
  UNIQUE (chain_id, tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS idx_trades_trader ON trades(trader, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_trades_asset ON trades(asset, timestamp DESC);

CREATE TABLE IF NOT EXISTS positions (
  chain_id INTEGER NOT NULL,
  trader TEXT NOT NULL,
  asset TEXT NOT NULL,
  direction TEXT NOT NULL, -- 'LONG' | 'SHORT'
  shares TEXT NOT NULL,
  debt_shares TEXT NOT NULL DEFAULT '0',
  reserved_close_shares TEXT NOT NULL DEFAULT '0',
  collateral_usdc TEXT NOT NULL DEFAULT '0', -- cumulative margin / principal
  entry_notional_usdc TEXT NOT NULL DEFAULT '0',
  avg_entry_price_18 TEXT NOT NULL DEFAULT '0',
  position_epoch INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL, -- 'OPEN' | 'CLOSED' | 'LIQUIDATED'
  opened_at INTEGER NOT NULL,
  closed_at INTEGER,
  last_tx_hash TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (chain_id, trader, asset, direction)
);
CREATE INDEX IF NOT EXISTS idx_positions_status ON positions(status, direction, asset);

CREATE TABLE IF NOT EXISTS position_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  trader TEXT NOT NULL,
  asset TEXT NOT NULL,
  direction TEXT NOT NULL,
  position_epoch INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  shares_after TEXT NOT NULL,
  debt_shares_after TEXT NOT NULL,
  exec_price_18 TEXT NOT NULL DEFAULT '0',
  block_number INTEGER NOT NULL,
  timestamp INTEGER NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  chain_id INTEGER NOT NULL,
  order_id INTEGER NOT NULL,
  trader TEXT NOT NULL,
  asset TEXT NOT NULL,
  order_type INTEGER NOT NULL,      -- BrokexTypes.OrderType enum index 0..7
  order_type_name TEXT NOT NULL,    -- LIMIT_OPEN_LONG, LIMIT_CLOSE_LONG, STOP_LOSS_LONG, TAKE_PROFIT_LONG, etc.
  direction TEXT NOT NULL,          -- 'LONG' | 'SHORT'
  amount TEXT NOT NULL,             -- marginUsdc for open, shares for close
  leverage_bps INTEGER NOT NULL DEFAULT 0,
  max_slippage_bps INTEGER NOT NULL DEFAULT 0,
  trigger_price_18 TEXT NOT NULL,
  expiry INTEGER NOT NULL DEFAULT 0,
  position_epoch INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,             -- 'ACTIVE' | 'EXECUTED' | 'CANCELLED' | 'EXPIRED'
  created_block INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  created_tx_hash TEXT NOT NULL,
  settled_at INTEGER,
  settled_tx_hash TEXT,
  exec_price_18 TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (chain_id, order_id)
);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status, asset);
CREATE INDEX IF NOT EXISTS idx_orders_trader ON orders(trader, order_id DESC);

CREATE TABLE IF NOT EXISTS order_executions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  order_id INTEGER NOT NULL,
  trader TEXT NOT NULL,
  asset TEXT NOT NULL,
  order_type_name TEXT NOT NULL,
  execution_kind TEXT NOT NULL, -- 'LIMIT_EXECUTED' | 'SL_TRIGGERED' | 'TP_TRIGGERED' | 'CLOSE_EXECUTED' | 'CLEANED'
  requested_shares TEXT,
  closed_shares TEXT,
  trigger_risk_price_18 TEXT,
  exec_price_18 TEXT NOT NULL,
  block_number INTEGER NOT NULL,
  timestamp INTEGER NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  UNIQUE (chain_id, tx_hash, log_index)
);

CREATE TABLE IF NOT EXISTS liquidations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  trader TEXT NOT NULL,
  asset TEXT NOT NULL,
  direction TEXT NOT NULL, -- 'LONG' | 'SHORT'
  liquidator TEXT NOT NULL,
  shares_closed TEXT NOT NULL,
  exec_price_18 TEXT NOT NULL,
  bad_debt_usdc TEXT NOT NULL DEFAULT '0',
  block_number INTEGER NOT NULL,
  timestamp INTEGER NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  UNIQUE (chain_id, tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS idx_liquidations_ts ON liquidations(timestamp DESC);

CREATE TABLE IF NOT EXISTS repayments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  trader TEXT NOT NULL,
  asset TEXT NOT NULL,
  source TEXT NOT NULL, -- 'CLOSE' | 'ADD_MARGIN' | 'LIQUIDATION'
  debt_repaid_usdc TEXT NOT NULL,
  bad_debt_usdc TEXT NOT NULL DEFAULT '0',
  block_number INTEGER NOT NULL,
  timestamp INTEGER NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS margin_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  trader TEXT NOT NULL,
  asset TEXT NOT NULL,
  direction TEXT NOT NULL,
  amount_usdc TEXT NOT NULL,
  block_number INTEGER NOT NULL,
  timestamp INTEGER NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  UNIQUE (chain_id, tx_hash, log_index)
);

-- ============================================================================
-- 5. LP HOLDERS TABLES
-- ============================================================================
CREATE TABLE IF NOT EXISTS lp_holders (
  chain_id INTEGER NOT NULL,
  address TEXT NOT NULL,
  balance_shares TEXT NOT NULL,
  last_transfer_block INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (chain_id, address)
);

CREATE TABLE IF NOT EXISTS lp_transfer_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  from_address TEXT NOT NULL,
  to_address TEXT NOT NULL,
  shares TEXT NOT NULL,
  block_number INTEGER NOT NULL,
  timestamp INTEGER NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  UNIQUE (chain_id, tx_hash, log_index)
);

CREATE TABLE IF NOT EXISTS holder_balance_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  address TEXT NOT NULL,
  balance_shares TEXT NOT NULL,
  assets_equivalent_usdc TEXT NOT NULL,
  block_number INTEGER NOT NULL,
  timestamp INTEGER NOT NULL
);

-- ============================================================================
-- 6. EXTERNAL MARKET DATA TABLES (Analytics Only - Never Used for NAV/Liquidations)
-- ============================================================================
CREATE TABLE IF NOT EXISTS asset_metadata (
  symbol TEXT PRIMARY KEY,          -- 'NVDAc', 'AAPLc', ..., 'SPCXc'
  underlying_ticker TEXT NOT NULL,  -- 'NVDA', 'AAPL', ..., 'SPCX'
  company_name TEXT NOT NULL,
  is_public_equity INTEGER NOT NULL DEFAULT 1,
  asset_address TEXT,
  pool_address TEXT,
  chainlink_feed TEXT,
  asset_decimals INTEGER NOT NULL DEFAULT 8,
  brokex_registered INTEGER NOT NULL DEFAULT 0,
  brokex_active INTEGER NOT NULL DEFAULT 0,
  brokex_long_enabled INTEGER NOT NULL DEFAULT 0,
  brokex_short_enabled INTEGER NOT NULL DEFAULT 0,
  cik TEXT,
  metadata_json TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS yahoo_quotes (
  ticker TEXT PRIMARY KEY,
  price REAL,
  previous_close REAL,
  open_price REAL,
  day_high REAL,
  day_low REAL,
  change_abs REAL,
  change_pct REAL,
  volume INTEGER,
  avg_volume INTEGER,
  fifty_two_week_high REAL,
  fifty_two_week_low REAL,
  market_cap REAL,
  market_state TEXT,
  currency TEXT,
  raw_json TEXT,
  fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS yahoo_ohlcv (
  ticker TEXT NOT NULL,
  timeframe TEXT NOT NULL, -- '5m' | '1h' | '1d'
  candle_ts INTEGER NOT NULL,
  open REAL NOT NULL,
  high REAL NOT NULL,
  low REAL NOT NULL,
  close REAL NOT NULL,
  volume INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ticker, timeframe, candle_ts)
);

CREATE TABLE IF NOT EXISTS yahoo_fundamentals (
  ticker TEXT PRIMARY KEY,
  market_cap REAL,
  enterprise_value REAL,
  trailing_pe REAL,
  forward_pe REAL,
  eps_trailing REAL,
  eps_forward REAL,
  revenue_ttm REAL,
  profit_margins REAL,
  dividend_yield REAL,
  earnings_json TEXT,
  dividends_json TEXT,
  splits_json TEXT,
  raw_json TEXT,
  fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS gecko_pool_data (
  pool_address TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  network TEXT NOT NULL DEFAULT 'base',
  price_usd REAL,
  reserve_usd REAL,
  volume_24h_usd REAL,
  tx_count_24h INTEGER,
  price_change_24h_pct REAL,
  raw_json TEXT,
  fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS gecko_ohlcv (
  pool_address TEXT NOT NULL,
  timeframe TEXT NOT NULL, -- '1m' | '5m' | '15m' | '1h' | '4h' | '1d'
  candle_ts INTEGER NOT NULL,
  open REAL NOT NULL,
  high REAL NOT NULL,
  low REAL NOT NULL,
  close REAL NOT NULL,
  volume_usd REAL NOT NULL,
  PRIMARY KEY (pool_address, timeframe, candle_ts)
);

CREATE TABLE IF NOT EXISTS dexscreener_pairs (
  pair_address TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  dex_id TEXT NOT NULL,
  price_usd REAL,
  price_native REAL,
  liquidity_usd REAL,
  fdv REAL,
  market_cap REAL,
  volume_m5 REAL,
  volume_h1 REAL,
  volume_h6 REAL,
  volume_h24 REAL,
  buys_m5 INTEGER,
  sells_m5 INTEGER,
  buys_h1 INTEGER,
  sells_h1 INTEGER,
  buys_h6 INTEGER,
  sells_h6 INTEGER,
  buys_h24 INTEGER,
  sells_h24 INTEGER,
  price_change_m5 REAL,
  price_change_h1 REAL,
  price_change_h6 REAL,
  price_change_h24 REAL,
  raw_json TEXT,
  fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS aerodrome_pool_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  symbol TEXT NOT NULL,
  pool_address TEXT NOT NULL,
  block_number INTEGER NOT NULL,
  timestamp INTEGER NOT NULL,
  sqrt_price_x96 TEXT NOT NULL,
  tick INTEGER NOT NULL,
  liquidity TEXT NOT NULL,
  observation_cardinality INTEGER NOT NULL,
  unlocked INTEGER NOT NULL,
  spot_price_18 TEXT NOT NULL,
  twap_price_18 TEXT,
  twap_available INTEGER NOT NULL DEFAULT 0,
  chainlink_price_18 TEXT,
  chainlink_updated_at INTEGER,
  risk_price_18 TEXT
);
CREATE INDEX IF NOT EXISTS idx_aero_snap_symbol ON aerodrome_pool_snapshots(symbol, timestamp DESC);

CREATE TABLE IF NOT EXISTS aerodrome_twap_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  symbol TEXT NOT NULL,
  pool_address TEXT NOT NULL,
  block_number INTEGER NOT NULL,
  timestamp INTEGER NOT NULL,
  twap_window_seconds INTEGER NOT NULL,
  twap_price_18 TEXT NOT NULL,
  spot_price_18 TEXT NOT NULL,
  chainlink_price_18 TEXT
);

-- ============================================================================
-- 7. AI FINANCIAL NEWS TABLES
-- ============================================================================
CREATE TABLE IF NOT EXISTS news_articles (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  slug TEXT NOT NULL,
  primary_ticker TEXT NOT NULL,
  tickers_json TEXT NOT NULL,
  headline_summary TEXT NOT NULL,
  facts_json TEXT NOT NULL,            -- verified source facts
  ai_interpretation TEXT NOT NULL,     -- clearly labeled AI market interpretation
  article_body_markdown TEXT NOT NULL,
  sentiment TEXT NOT NULL,             -- 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'MIXED'
  importance_score INTEGER NOT NULL DEFAULT 50,
  dedup_hash TEXT NOT NULL UNIQUE,
  published_at INTEGER NOT NULL,
  ai_generated_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_news_published ON news_articles(published_at DESC);
CREATE INDEX IF NOT EXISTS idx_news_ticker ON news_articles(primary_ticker, published_at DESC);

CREATE TABLE IF NOT EXISTS news_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id TEXT NOT NULL,
  source_name TEXT NOT NULL,   -- 'SEC EDGAR' | 'GDELT' | 'RSS' | 'PR' | 'SEARCH'
  source_title TEXT NOT NULL,
  source_url TEXT NOT NULL,
  published_at INTEGER,
  retrieved_at INTEGER NOT NULL,
  FOREIGN KEY (article_id) REFERENCES news_articles(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS news_entities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id TEXT NOT NULL,
  ticker TEXT NOT NULL,
  company_name TEXT NOT NULL,
  relevance_score INTEGER NOT NULL DEFAULT 50,
  FOREIGN KEY (article_id) REFERENCES news_articles(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS news_summaries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope TEXT NOT NULL, -- 'market' | 'NVDA' | ...
  summary_markdown TEXT NOT NULL,
  key_drivers_json TEXT NOT NULL,
  source_article_ids_json TEXT NOT NULL,
  generated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS news_alerts (
  id TEXT PRIMARY KEY,
  article_id TEXT,
  ticker TEXT NOT NULL,
  severity TEXT NOT NULL, -- 'INFO' | 'HIGH' | 'CRITICAL'
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  source_urls_json TEXT NOT NULL,
  acknowledged INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_news_alerts_ts ON news_alerts(created_at DESC);

-- ============================================================================
-- 8. INFRASTRUCTURE, PAYMASTER & MONITORING TABLES
-- ============================================================================
CREATE TABLE IF NOT EXISTS user_operations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  op_key TEXT NOT NULL UNIQUE, -- idempotency key e.g. executeOrder:123 or liquidateLong:0x...:0x...
  chain_id INTEGER NOT NULL,
  user_op_hash TEXT,
  tx_hash TEXT,
  smart_account TEXT NOT NULL,
  entry_point TEXT NOT NULL,
  target_contract TEXT NOT NULL,
  function_selector TEXT NOT NULL,
  function_name TEXT NOT NULL,
  calldata_hex TEXT NOT NULL,
  nonce TEXT,
  sponsorship_status TEXT NOT NULL, -- 'PENDING' | 'SPONSORED' | 'REJECTED' | 'DRY_RUN'
  execution_status TEXT NOT NULL,   -- 'PENDING' | 'SUBMITTED' | 'SUCCESS' | 'REVERTED' | 'FAILED' | 'DRY_RUN'
  gas_used TEXT,
  actual_gas_cost_wei TEXT,
  revert_reason TEXT,
  dry_run INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_ops_status ON user_operations(execution_status, created_at DESC);

CREATE TABLE IF NOT EXISTS paymaster_operations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  op_key TEXT NOT NULL,
  chain_id INTEGER NOT NULL,
  smart_account TEXT NOT NULL,
  target_contract TEXT NOT NULL,
  function_selector TEXT NOT NULL,
  policy_allowed INTEGER NOT NULL,
  policy_reason TEXT,
  sponsorship_requested INTEGER NOT NULL DEFAULT 0,
  sponsorship_granted INTEGER NOT NULL DEFAULT 0,
  paymaster_and_data TEXT,
  estimated_gas_cost_wei TEXT,
  actual_gas_cost_wei TEXT,
  user_op_hash TEXT,
  tx_hash TEXT,
  error_message TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_paymaster_ops_ts ON paymaster_operations(created_at DESC);

CREATE TABLE IF NOT EXISTS bot_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bot_name TEXT NOT NULL, -- 'order-executor' | 'liquidation' | 'fifo' | 'indexer' | 'news'
  level TEXT NOT NULL,    -- 'info' | 'warn' | 'error'
  message TEXT NOT NULL,
  context_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bot_logs_ts ON bot_logs(bot_name, created_at DESC);

CREATE TABLE IF NOT EXISTS provider_health (
  provider_name TEXT PRIMARY KEY,
  status TEXT NOT NULL, -- 'HEALTHY' | 'DEGRADED' | 'DOWN' | 'DISABLED'
  last_success_at INTEGER,
  last_error_at INTEGER,
  last_error_message TEXT,
  latency_ms INTEGER,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS provider_errors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_name TEXT NOT NULL,
  error_message TEXT NOT NULL,
  context_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS system_health (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chain_id INTEGER NOT NULL,
  base_head_block INTEGER NOT NULL,
  last_indexed_block INTEGER NOT NULL,
  indexing_delay_blocks INTEGER NOT NULL,
  ws_healthy INTEGER NOT NULL,
  rpc_healthy INTEGER NOT NULL,
  sqlite_healthy INTEGER NOT NULL,
  paymaster_healthy INTEGER NOT NULL,
  bundler_healthy INTEGER NOT NULL,
  snapshot_json TEXT NOT NULL,
  recorded_at INTEGER NOT NULL
);
