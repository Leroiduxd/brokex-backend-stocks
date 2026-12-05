# Brokex V1 Backend

Complete Node.js + TypeScript + Fastify + Viem + SQLite (WAL) backend for **Brokex V1** on Base Mainnet (`chainId = 8453`).

> **Full Architecture & API Documentation (with Mermaid diagrams):** see [DOCS.md](./DOCS.md).

## Contract Source Verification

- **Authoritative Branch:** `cleanup/final-contract-simplification`
- **Verified Simplified Commit:** `c61751cc2ada2f771a7520314c15732e5ecc3a08` (ancestor of current branch HEAD)
- **Initial Protocol Scope:**
  - Network: Base Mainnet (`8453`)
  - Active Market: `NVDAc` (`LONG` enabled, `SHORT` disabled, `Aave` disabled)
  - External Market Analytics Universe: `NVDAc`, `AAPLc`, `MSFTc`, `GOOGLc`, `AMZNc`, `METAc`, `TSLAc`, `SPCXc` (`SpaceX` — privately held, no Yahoo quote fabricated)

---

## Project Layout

```text
backend/
  src/
    api/routes/             # Fastify REST route definitions (/api/v1/*)
    api/controllers/        # Request handlers
    blockchain/
      abis/                 # Auto-generated Foundry ABIs + manifest.json
      clients/              # Viem HTTP + WebSocket Base RPC clients
      contracts/            # Typed contract helpers bound to generated ABIs
      discovery/            # Automatic protocol discovery from BROKEX_VAULT_ADDRESS
      readers/              # On-chain Vault, LongManager, Router, Aerodrome & Chainlink readers
    indexer/
      backfill/             # Event decoding & SQLite state application
      listeners/            # Historical backfill & reorg rollback detection
      reconciliation/       # Periodic on-chain state reconciliation
    database/
      migrations/           # SQLite WAL schema (001_initial_schema.sql)
      repositories/         # Modular SQLite repositories
    services/
      vault/                # ERC-4626 NAV (BrokexVault.totalAssets()), liquidity, holders
      fifo/                 # Strict FIFO withdrawal queue service
      trading/              # LONG positions, orders, liquidations, history
      assets/               # 8-asset metadata & availability service
      market-data/          # Yahoo Finance, GeckoTerminal, DexScreener & Aerodrome RPC
      news-intelligence/    # SEC EDGAR, GDELT, RSS, Search + AI synthesis & alerts
      analytics/            # Activity feed & metrics
    workers/
      order-executor/       # Automated LONG Limit / SL / TP executor
      liquidation/          # Automated LONG liquidation bot (Aerodrome TWAP authority)
      fifo/                 # Automated FIFO withdrawal keeper
    paymaster/
      smart-account/        # Coinbase Smart Account v1.1 (Keeper Wallet 2)
      bundler/              # CDP Bundler compatibility & EntryPoint discovery
      sponsorship/          # CDP Paymaster client & endpoint verification
      policies/             # Restrictive allowlist (executeOrder, liquidateLong, processWithdrawals)
      transaction-manager/  # Idempotent lock, simulation, nonce serialization, UserOp lifecycle
    websocket/              # Targeted real-time WS event bus (/ws)
    monitoring/             # Health, indexing delay, Paymaster & bot telemetry
    config/                 # Zod-validated env config & feature flags
    utils/                  # Logger (with secret redaction) & exact integer BigInt math
    server.ts               # Fastify + background workers entrypoint
  scripts/
    generate-abis.ts        # Compiles Solidity contracts & regenerates ABIs + manifest.json
    discover-protocol.ts    # Runs live discovery from BROKEX_VAULT_ADDRESS
    run-migrations.ts       # Applies SQLite migrations
  tests/                    # Vitest unit, API, Paymaster & Anvil EVM integration tests
```

---

## Setup & Commands

```bash
cd brokex-v1/backend
cp .env.example .env
# Edit .env with BROKEX_VAULT_ADDRESS, BASE_RPC_URL, BASE_WS_URL, DEPLOYMENT_BLOCK, etc.

npm install
npm run abis:generate   # Verifies git commit, runs `forge build`, extracts all ABIs + manifest.json
npm run migrate         # Creates SQLite WAL database & applies schema migrations
npm run discover        # Tests automatic contract discovery against Base RPC
npm run typecheck       # TypeScript strict verification
npm run build           # Compiles to dist/
npm test                # Runs Vitest suite (including live Anvil EVM contract integration)
npm run dev             # Runs development server
npm start               # Runs compiled production server
```

---

## Security & Operational Guidelines

1. **Two-Wallet Separation**:
   - **Wallet 1 (Ledger)**: `OWNER_ADDRESS` & `TREASURY_ADDRESS`. Never provide Wallet 1's private key to the backend.
   - **Wallet 2 (Keeper)**: Controls the Coinbase Smart Account (`KEEPER_SMART_ACCOUNT_ADDRESS`). Has zero admin privileges on `BrokexRegistry`. In production, inject signing credentials via CDP Server Wallet or KMS.
2. **Dry-Run By Default**:
   - `BOT_DRY_RUN=true` and `BOT_EXECUTION_ENABLED=false` are enabled by default. All Keeper operations are simulated via `eth_call` and logged to `user_operations` / `paymaster_operations` without broadcasting.
   - Only enable execution (`BOT_DRY_RUN=false`, `BOT_EXECUTION_ENABLED=true`) after verifying `CDP_PAYMASTER_URL`, `KEEPER_SMART_ACCOUNT_ADDRESS`, and `GET /api/v1/monitoring/overview`.
3. **Dual Keeper Execution Mode (`DIRECT` & `PAYMASTER`)**:
   - `KEEPER_EXECUTION_MODE=DIRECT` (default): Keeper EOA signs and submits transactions directly on Base Mainnet (chain ID `8453`), paying gas in ETH with serialized nonce management, Base L1 fee estimation, `KEEPER_MIN_ETH_BALANCE`, `KEEPER_MAX_TX_COST_ETH`, and `KEEPER_MAX_DAILY_GAS_ETH` protections. Coinbase Paymaster/Bundler credentials are not required.
   - `KEEPER_EXECUTION_MODE=PAYMASTER`: Preserves Coinbase Smart Account, CDP Bundler, EntryPoint, and CDP Paymaster sponsorship (`PAYMASTER_REQUIRED=true` never silently falls back to `DIRECT`).
   - Only `BrokexRouter.executeOrder`, `LongManager.liquidateLong`, and `BrokexVault.processWithdrawals` are allowlisted in both modes.
   - `SHORT_ENABLED=false` and `AAVE_ENABLED=false` are enforced at both policy and worker layers.
4. **Accounting Integrity**:
   - All financial amounts are stored in SQLite as exact integer strings (`TEXT`).
   - LP Vault NAV is read strictly from `BrokexVault.totalAssets()`. External market data (Yahoo, GeckoTerminal, DexScreener) is strictly isolated for frontend analytics and never influences NAV, debt, or liquidations.

---

## Frontend Integration Reference

### REST Endpoints
- **Vault**: `/api/v1/vault/overview`, `/balance-sheet`, `/assets`, `/liquidity`, `/history`, `/performance`, `/holders`, `/operations`, `/config`
- **FIFO**: `/api/v1/fifo/overview`, `/queue`, `/queue/:id`, `/history`, `/stats`, `/wallet/:address`
- **Trading**: `/api/v1/trading/overview`, `/positions`, `/positions/:id`, `/orders`, `/orders/:id`, `/history`, `/liquidations`, `/asset/:asset`
- **Market Data & Assets**: `/api/v1/assets`, `/api/v1/assets/:symbol`, `/api/v1/market-data/:symbol`, `/api/v1/activity`
- **News**: `/api/v1/news`, `/api/v1/news/:id`, `/api/v1/news/company/:ticker`, `/api/v1/news/alerts`, `/api/v1/news/market`
- **Monitoring, Keeper & Paymaster**: `/api/v1/health`, `/api/v1/config`, `/api/v1/monitoring/overview`, `/api/v1/monitoring/logs`, `/api/v1/monitoring/providers`, `/api/v1/keeper/status`, `/api/v1/keeper/operations`, `/api/v1/paymaster/status`, `/api/v1/paymaster/operations`, `/api/v1/bots/status`

### WebSocket (`ws://<host>:<port>/ws`)
Subscribe optionally by sending:
```json
{ "action": "subscribe", "topics": ["vault:update", "position:update", "order:executed", "market:pool:update", "news:alert"] }
```
Events emitted: `vault:update`, `fifo:update`, `position:update`, `order:new`, `order:executed`, `order:cancelled`, `liquidation:new`, `activity:new`, `market:quote:update`, `market:pool:update`, `news:new`, `news:alert`, `keeper:status`, `paymaster:status`, `paymaster:operation`, `bot:status`, `system:health`.
