# Documentation Complète — Brokex V1 Backend

> **Réseau :** Base Mainnet (`chainId = 8453`) · **Endpoint Public :** `https://api.brokex.trade` · **WebSocket :** `wss://api.brokex.trade/ws`  
> **Contrats Source :** Branche `cleanup/final-contract-simplification` (commit vérifié `c61751cc2ada2f771a7520314c15732e5ecc3a08`)  
> **Périmètre Initial :** `NVDAc` **LONG ONLY** (`SHORT_ENABLED=false`, `AAVE_ENABLED=false`, `BOT_DRY_RUN=true`)

---

## 1. Architecture Générale

```mermaid
flowchart TD
    FE["Frontend (brokex.trade)"] -->|HTTPS REST & WSS| NGX["Nginx Reverse Proxy (SSL)\napi.brokex.trade -> 127.0.0.1:3000"]
    NGX --> API["Fastify Server (src/server.ts)\nREST /api/v1/* + WebSocket /ws"]

    API --> SVC["Domain Services\nVault · FIFO · Trading · Assets · Analytics · Monitoring"]
    SVC --> DB[("SQLite (WAL Mode)\n48 Tables · Exact Integer Strings")]

    IDX["Blockchain Indexer\nBackfill + WS/HTTP + Reorg + Reconciliation"] --> DB
    IDX -->|Targeted Events| WS["RealtimeEventBus (/ws)"]
    WS --> API

    RPC["Base Mainnet RPC / WS\n(chainId = 8453)"] <--> IDX
    RPC <--> DISC["Auto Contract Discovery\n(from BROKEX_VAULT_ADDRESS)"]
    RPC <--> SVC

    WRK["Keeper Workers\nOrderExecutor · LongLiquidation · FifoKeeper"] --> PM["SponsoredTransactionManager\nPolicy · Lock · Simulate · Nonce Queue"]
    PM -->|Dry-Run: Simulate Only| RPC
    PM -->|Live: UserOp + Sponsorship| CDP["Coinbase CDP\nPaymaster & Bundler"]
    CDP -->|EntryPoint v0.6| SA["Keeper Smart Account\n(CoinbaseSmartWallet v1.1)"]
    SA --> CONTRACTS["Brokex V1 Contracts\nVault · Registry · Router · LongManager · ShortManager"]

    MKT["External Market Data\nYahoo · GeckoTerminal · DexScreener · Aerodrome"] --> DB
    NEWS["AI Financial News\nSEC EDGAR · GDELT · RSS · Search"] --> DB
```

---

## 2. Contrats Déployés & Séparation des Rôles

### Contrats Base Mainnet (`8453`)

| Contrat | Adresse Base Mainnet | Rôle |
|---|---|---|
| **`BrokexVault`** | `0x7a463b9fB2488c485ee494b43fFDf20448F89148` | ERC-4626 (`brkUSDC`, 9 décimales), NAV $O(1)$, file FIFO stricte |
| **`BrokexRegistry`** | `0x9fF053AD0A45AD2E237bc7E203eaa272D231F298` | Configuration centrale, marchés, oracles Mode A, frais, taux |
| **`BrokexRouter`** | `0xCC3841B1F06105614F8FCB21911f311348Fb1d26` | Point d'entrée traders unique, ordres Limit / SL / TP |
| **`LongManager`** | `0x9fa2C73dD528Fd8A448ea8aE282b304cf8f7D24e` | Positions LONG cumulatives, dette globale, liquidations |
| **`ShortManager`** | `0x9Dbc429A4E0B5C45F6b1Df10fD6eD496028148b2` | Déployé pour câblage 5 contrats — **désactivé** (`shortEnabled = false`) |
| **`USDC`** | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` | Collatéral / actif de base (6 décimales) |
| **`NVDAc`** | `0xb20000000000000000000078ee7ce2fE4908108C` | Seul actif initialement activé (LONG 1.0x–2.0x) |

### Architecture Deux Wallets

| Wallet | Adresse | Permissions & Usage |
|---|---|---|
| **Wallet 1 (Ledger)** | `0x22249D0e6c013aa6d7E183b56e9f31835c763Ce6` | `OWNER` & `TREASURY` — jamais exposé au backend |
| **Wallet 2 (Keeper EOA)** | `0x06b039584b3B17359A1fd1C9c8F656350ec3Bf82` | Signataire sans fonds ni droits admin |
| **Keeper Smart Account** | `0x9E44A42784D282226E668d5C565ec9adfF8ca5E7` | `CoinbaseSmartWallet` v1.1 (EntryPoint v0.6 `0x5FF137D4...`) sponsorisé par CDP Paymaster |

---

## 3. Découverte Automatique & Indexer Blockchain

### Chaîne de Découverte (`src/blockchain/discovery/index.ts`)

```mermaid
flowchart LR
    ENV["BROKEX_VAULT_ADDRESS"] --> V["BrokexVault\nregistry(), asset(), totalAssets()"]
    V --> R["BrokexRegistry\nrouter(), longManager(), shortManager()\ntreasury(), owner(), operator()\ngetFeeConfig(), getLongRateConfig()"]
    R --> A["getActiveAssets()\ngetAssetConfig(NVDAc)"]
    A --> P["Aerodrome CL Pool\n0x853F...7ab9 (TWAP 300s)"]
    A --> CL["Chainlink NVDA 24/7\n0x48D9...f944 (Check)"]
```

### Pipeline d'Indexation (`src/indexer/`)

```mermaid
sequenceDiagram
    participant Chain as Base Mainnet (RPC/WS)
    participant Idx as BlockchainIndexer
    participant DB as SQLite (WAL)
    participant WS as WebSocket /ws

    Note over Idx: Démarrage : reprise depuis last_indexed_block + 1
    Idx->>Chain: eth_getLogs (batches de 2000 blocs, confirmations=2)
    Chain-->>Idx: Logs bruts des 5 contrats
    Idx->>Idx: Décodage via ABIs compilés (src/blockchain/abis/)
    Idx->>DB: INSERT chain_events (UNIQUE chain_id, tx_hash, log_index)
    Idx->>DB: Mise à jour trades, positions, orders, fifo_requests, lp_holders

    loop Temps réel (WS + Polling fallback)
        Chain-->>Idx: Nouveau bloc
        Idx->>Chain: Vérification blockHash (détection Reorg)
        alt Réorganisation détectée
            Idx->>DB: rollbackFromBlock(forkBlock) + re-backfill canonique
        else Bloc canonique
            Idx->>DB: Stockage événements + états mis à jour
            Idx->>WS: Broadcast ciblé (vault:update, position:update, order:new...)
        end
    end
```

---

## 4. Cycle de Vie Coinbase Paymaster & Bots Keepers

```mermaid
sequenceDiagram
    participant Bot as Worker (Order / Liq / FIFO)
    participant Pol as PaymasterPolicyEngine
    participant Lock as SQLite user_operations
    participant RPC as Base RPC (simulateContract)
    participant CDP as Coinbase Paymaster & Bundler

    Bot->>Pol: Évaluer cible + sélecteur + SmartAccount + budget
    alt Hors allowlist / SHORT / Aave / Admin
        Pol-->>Bot: REJECTED (journalisé dans paymaster_operations)
    else Autorisé (executeOrder / liquidateLong / processWithdrawals)
        Bot->>Lock: acquireUserOpLock(opKey)
        alt Déjà PENDING / SUBMITTED / SUCCESS
            Lock-->>Bot: SKIPPED_LOCKED (anti-doublon)
        else Verrou acquis
            Bot->>RPC: simulateContract() depuis SmartAccount
            alt Simulation revert
                RPC-->>Bot: SIMULATION_FAILED
            else Simulation OK
                alt BOT_DRY_RUN=true ou BOT_EXECUTION_ENABLED=false
                    Bot->>Lock: Statut = DRY_RUN (aucun envoi on-chain)
                else Exécution activée (PAYMASTER_REQUIRED=true)
                    Bot->>CDP: Sponsor + Sign + eth_sendUserOperation
                    CDP-->>Bot: userOpHash
                    Bot->>CDP: waitForUserOperationReceipt
                    CDP-->>Bot: Receipt on-chain (success / revert + gasUsed)
                    Bot->>Lock: Mise à jour SUCCESS / REVERTED + logs décodés
                end
            end
        end
    end
```

### Opérations Autorisées par la Politique Paymaster

| Contrat | Fonction | Sélecteur | Bot |
|---|---|---|---|
| `BrokexRouter` | `executeOrder(uint256,uint128,uint48)` | `0x9a5c352c` | `OrderExecutorWorker` |
| `LongManager` | `liquidateLong(address,address,uint128,uint128,uint48)` | `0xcf8e546f` | `LongLiquidationWorker` |
| `BrokexVault` | `processWithdrawals(uint256)` | `0x152fcb0c` | `FifoKeeperWorker` |

---

## 5. Modèle de Données SQLite (48 Tables)

> Tous les montants financiers (`USDC` 6 déc., `brkUSDC` 9 déc., `shares` 8 déc., `price18`, `longDebtIndex` `1e27`) sont stockés sous forme d'entiers exacts (`TEXT`) afin d'éviter toute perte de précision.

```mermaid
erDiagram
    blocks ||--o{ chain_events : "contient"
    positions ||--o{ position_history : "historise"
    orders ||--o{ order_executions : "exécute"
    fifo_requests ||--o{ fifo_events : "journalise"
    fifo_requests ||--o{ fifo_payment_history : "paie"
    news_articles ||--o{ news_sources : "cite"
    news_articles ||--o{ news_entities : "mentionne"
    user_operations ||--o{ paymaster_operations : "audit"
```

- **Blockchain :** `blocks`, `chain_events`, `indexer_state`, `sync_checkpoints`, `contract_registry`, `contract_config_history`
- **Vault & LP :** `vault_snapshots`, `vault_operations`, `vault_metrics_history`, `lp_price_history`, `liquidity_history`, `yield_history`, `lp_holders`, `lp_transfer_history`, `holder_balance_snapshots`
- **FIFO :** `fifo_requests`, `fifo_events`, `fifo_payment_history`
- **Trading :** `trades`, `positions`, `position_history`, `orders`, `order_executions`, `liquidations`, `repayments`, `margin_history`
- **Market Data (analytique uniquement) :** `asset_metadata`, `yahoo_quotes`, `yahoo_ohlcv`, `yahoo_fundamentals`, `gecko_pool_data`, `gecko_ohlcv`, `dexscreener_pairs`, `aerodrome_pool_snapshots`, `aerodrome_twap_history`
- **AI News :** `news_articles`, `news_sources`, `news_entities`, `news_summaries`, `news_alerts`
- **Infrastructure :** `user_operations`, `paymaster_operations`, `bot_logs`, `provider_health`, `provider_errors`, `system_health`

---

## 6. Référence des API REST & WebSocket

### Vault (`/api/v1/vault/*`)
- `GET /api/v1/vault/overview` — NAV directe (`BrokexVault.totalAssets()`), prix LP, liquidité disponible, dette LONG, APR, statut Aave (`DISABLED`)
- `GET /api/v1/vault/balance-sheet` — Bilan comptable $O(1)$ sans provisions
- `GET /api/v1/vault/assets` — Actifs enregistrés et flags protocole
- `GET /api/v1/vault/liquidity` — USDC idle, réserve FIFO, liquidité disponible pour nouveaux LONGs
- `GET /api/v1/vault/history?range=7D&interval=1h` — Historique métriques & prix LP
- `GET /api/v1/vault/performance` — Rendement et APR LONG
- `GET /api/v1/vault/holders` — Détenteurs de `brkUSDC`
- `GET /api/v1/vault/operations` — Dépôts, retraits, emprunts LONG
- `GET /api/v1/vault/config` — Adresses et paramètres du Vault

### FIFO (`/api/v1/fifo/*`)
- `GET /api/v1/fifo/overview` — `queueHead`, `queueTail`, `totalQueuedShares`, `queuedWithdrawalAssetsUsdc`
- `GET /api/v1/fifo/queue` — File d'attente ordonnée avec position et montant estimé
- `GET /api/v1/fifo/queue/:id` — Détail d'une requête et paiements partiels
- `GET /api/v1/fifo/history` — Historique des paiements FIFO
- `GET /api/v1/fifo/stats` — Statistiques de file
- `GET /api/v1/fifo/wallet/:address` — Requêtes FIFO d'une adresse

### Trading (`/api/v1/trading/*`)
- `GET /api/v1/trading/overview` — Vue globale marchés LONG, inventaires physiques, positions & ordres
- `GET /api/v1/trading/positions` — Positions LONG (avec `getLongHealth` live) ; rejette `direction=SHORT` tant que `SHORT_ENABLED=false`
- `GET /api/v1/trading/positions/:id` — Détail position (`<trader>-<asset>`)
- `GET /api/v1/trading/orders` & `/orders/:id` — Ordres on-chain
- `GET /api/v1/trading/history` — Historique des trades
- `GET /api/v1/trading/liquidations` — Liquidations indexées
- `GET /api/v1/trading/asset/:asset` — Résumé trading par actif

### Market Data, Assets & AI News
- `GET /api/v1/assets` & `/assets/:symbol` — Les 8 actifs (`NVDAc` actif LONG, 7 autres marqués indisponibles sur Brokex, `SPCXc` marqué non coté)
- `GET /api/v1/market-data/:symbol` — Sources séparées (Aerodrome on-chain, Yahoo Finance, GeckoTerminal, DexScreener)
- `GET /api/v1/activity` — Flux d'activité global
- `GET /api/v1/news`, `/news/:id`, `/news/company/:ticker`, `/news/alerts`, `/news/market` — Actualités sourcées (SEC EDGAR, GDELT, RSS) avec séparation Faits / Interprétation IA

### Monitoring & Paymaster
- `GET /api/v1/health` & `/api/v1/monitoring/overview` — Bloc Base, délai d'indexation, santé RPC/WS/SQLite/Paymaster/Bundler, état des 3 bots
- `GET /api/v1/monitoring/logs` & `/monitoring/providers` — Logs des bots et santé des fournisseurs
- `GET /api/v1/keeper/status` & `/keeper/operations` — Statut unifié du Keeper (`DIRECT` ou `PAYMASTER`), solde ETH, dépenses gaz journalières, historique unifié
- `GET /api/v1/paymaster/status` & `/paymaster/operations` — État Smart Account, EntryPoints, allowlist, historique `UserOperations`
- `GET /api/v1/bots/status` — Statut en direct des 3 workers
- `GET /api/v1/config` — Configuration publique (zéro secret exposé)

### Événements WebSocket (`wss://api.brokex.trade/ws`)
`vault:update`, `fifo:update`, `position:update`, `order:new`, `order:executed`, `order:cancelled`, `liquidation:new`, `activity:new`, `market:quote:update`, `market:pool:update`, `news:new`, `news:alert`, `paymaster:status`, `paymaster:operation`, `bot:status`, `system:health`.

---

## 7. Exploitation Production (VPS & PM2)

```bash
# Sur le VPS (ubuntu@51.178.43.25)
cd /home/ubuntu/brokex-backend-stocks

pm2 status                              # Vérifier brokex-backend-stocks (port 3000)
pm2 logs brokex-backend-stocks --lines 50
pm2 restart brokex-backend-stocks --update-env
```

- **Mode actuel** : `BOT_DRY_RUN=true` et `BOT_EXECUTION_ENABLED=false` (simulation `eth_call` complète, aucune transaction réelle envoyée).
- **Activation des keepers en réel** : uniquement après validation de la politique Paymaster CDP sur `0x9E44A42784D282226E668d5C565ec9adfF8ca5E7`, passer `BOT_DRY_RUN=false` et `BOT_EXECUTION_ENABLED=true` dans `.env` puis exécuter `pm2 restart brokex-backend-stocks --update-env`.
