-- Brokex V1 Migration 002: Unified Keeper Transactions & Persistent Daily Gas Tracking

CREATE TABLE IF NOT EXISTS keeper_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  op_key TEXT NOT NULL UNIQUE,
  chain_id INTEGER NOT NULL,
  execution_mode TEXT NOT NULL,
  signer_address TEXT NOT NULL,
  smart_account TEXT,
  target_contract TEXT NOT NULL,
  function_selector TEXT NOT NULL,
  function_name TEXT NOT NULL,
  calldata_hex TEXT NOT NULL,
  nonce TEXT,
  tx_hash TEXT,
  user_op_hash TEXT,
  status TEXT NOT NULL,
  dry_run INTEGER NOT NULL DEFAULT 1,
  estimated_gas TEXT,
  estimated_max_cost_wei TEXT,
  l2_gas_used TEXT,
  effective_gas_price_wei TEXT,
  l1_fee_wei TEXT,
  actual_gas_cost_wei TEXT,
  block_number INTEGER,
  error_reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_keeper_tx_mode_status ON keeper_transactions(execution_mode, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_keeper_tx_hash ON keeper_transactions(tx_hash);
CREATE INDEX IF NOT EXISTS idx_keeper_tx_fn ON keeper_transactions(function_name, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS keeper_daily_gas (
  day_utc TEXT NOT NULL,
  execution_mode TEXT NOT NULL,
  spent_wei TEXT NOT NULL DEFAULT '0',
  tx_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (day_utc, execution_mode)
);
