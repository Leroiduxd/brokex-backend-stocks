import type { AppConfig } from "../../config/index.js";
import type { DiscoveredProtocol } from "../../blockchain/discovery/index.js";

export interface EndpointDoc {
  method: "GET";
  path: string;
  category:
    | "Discovery & Docs"
    | "Vault"
    | "FIFO"
    | "Trading"
    | "Assets & Market Data"
    | "AI News"
    | "Monitoring & Keeper"
    | "Monitoring & Paymaster";
  summary: string;
  description: string;
  pathParams?: Record<string, string>;
  queryParams?: Record<string, string>;
  returns: Record<string, string>;
  notes?: string[];
}

export const API_ENDPOINTS_CATALOG: EndpointDoc[] = [
  // Discovery & Docs
  {
    method: "GET",
    path: "/api/v1/docs",
    category: "Discovery & Docs",
    summary: "Catalogue complet de l'API Brokex V1 (REST + WebSocket)",
    description:
      "Retourne la liste exhaustive de tous les endpoints REST et événements WebSocket, leurs paramètres, leurs champs de retour, les unités/décimales et les règles comptables.",
    returns: {
      apiVersion: "Version de l'API (v1)",
      baseUrl: "URL publique de production",
      websocketUrl: "URL WebSocket temps réel (/ws)",
      conventions: "Décimales exactes (USDC=6, brkUSDC=9, Actions=8, Prix=18, DebtIndex=27)",
      protocolScope: "État des flags actifs (LONG_ENABLED, SHORT_ENABLED, AAVE_ENABLED, BOT_DRY_RUN)",
      discoveredContracts: "Adresses découvertes on-chain depuis BrokexVault",
      endpointsCount: "Nombre total d'endpoints REST exposés",
      endpoints: "Tableau détaillé de tous les endpoints",
      websocketEvents: "Liste des 16 topics WebSocket et leur signification",
    },
  },
  {
    method: "GET",
    path: "/api/v1",
    category: "Discovery & Docs",
    summary: "Alias vers le catalogue complet /api/v1/docs",
    description: "Même réponse que GET /api/v1/docs pour faciliter la découverte à la racine de /api/v1.",
    returns: {
      sameAs: "/api/v1/docs",
    },
  },
  {
    method: "GET",
    path: "/api/v1/config",
    category: "Discovery & Docs",
    summary: "Configuration publique du protocole et manifeste ABI",
    description:
      "Expose les feature flags, le commit Solidity vérifié, et les contrats découverts on-chain. Ne contient jamais aucun secret (clé privée, URL CDP, clé API).",
    returns: {
      safeConfig: "nodeEnv, chainId, deploymentBlock, vaultConfigured, featureFlags, providers",
      abiManifest: "schemaVersion, sourceGitBranch, sourceGitCommit, verifiedSimplifiedCommit",
      discoveredProtocol: "Contrats, métadonnées USDC/brkUSDC, paramètres Registry et actifs enregistrés",
    },
  },

  // Vault
  {
    method: "GET",
    path: "/api/v1/vault/overview",
    category: "Vault",
    summary: "Vue d'ensemble du Vault LP (NAV officielle & liquidité)",
    description:
      "Lit directement BrokexVault.totalAssets() (source unique de vérité pour la NAV) et l'état de liquidité en temps réel (avec fallback sur le dernier snapshot SQLite).",
    returns: {
      configured: "boolean — true si BrokexVault est découvert",
      chainId: "number — 8453 (Base Mainnet)",
      blockNumber: "number — bloc RPC de lecture",
      timestamp: "number — timestamp Unix (secondes)",
      totalNavUsdc: "string (uint256, 6 déc.) — BrokexVault.totalAssets()",
      totalNavFormatted: "string — NAV formatée en USDC",
      lpSupplyShares: "string (uint256, 9 déc.) — offre totale de brkUSDC",
      lpSupplyFormatted: "string — brkUSDC formaté",
      lpPrice18: "string (uint256, 18 déc.) — valeur d'1.0 brkUSDC en USD (1e18)",
      lpPriceFormatted: "string — prix LP formaté",
      idleUsdc: "string (6 déc.) — USDC disponible hors unclaimed fallback",
      aaveSuppliedUsdc: "string (6 déc.) — '0' tant que AAVE_ENABLED=false",
      aaveStatus: "'DISABLED' | 'ENABLED'",
      outstandingLongDebtUsdc: "string (6 déc.) — créances LONG (principal + intérêts)",
      availableLiquidityUsdc: "string (6 déc.) — liquidité libre pour nouveaux LONGs (hors réserve FIFO)",
      fifoReservedUsdc: "string (6 déc.) — USDC réservé à la file de retrait FIFO",
      totalUnclaimedUsdc: "string (6 déc.) — fallback pull si destinataire blacklisté USDC",
      utilizationBps: "number (0..10000) — taux d'utilisation du Vault en bps",
      longAprBps: "number — taux d'intérêt annuel LONG courant en bps",
      longDebtIndexRay: "string (27 déc.) — index global de dette LONG (RAY=1e27)",
      brokexAccruedRevenueUsdc: "string (6 déc.) — revenus protocole isolés (exclus de la NAV)",
    },
  },
  {
    method: "GET",
    path: "/api/v1/vault/balance-sheet",
    category: "Vault",
    summary: "Bilan comptable du Vault (modèle O(1) sans provisions)",
    description:
      "Détaille la décomposition exacte de la NAV LP (idle + Aave + créances LONG), les obligations FIFO, et les revenus BROKEX strictement isolés.",
    returns: {
      accountingModel: "Formule exacte de la NAV",
      navSource: "'BrokexVault.totalAssets()'",
      assets: "{ idleUsdc, aaveSuppliedUsdc, aaveStatus, longReceivablesUsdc, totalNavUsdc }",
      obligationsAndReserves: "{ fifoReservedUsdc, unclaimedFallbackUsdc, availableForNewLongsUsdc }",
      isolatedProtocolRevenue: "{ brokexAccruedLongFeesUsdc, excludedFromLpNav: true }",
    },
  },
  {
    method: "GET",
    path: "/api/v1/vault/assets",
    category: "Vault",
    summary: "Actifs enregistrés dans BrokexRegistry",
    description: "Liste les marchés on-chain découverts et les flags LONG/SHORT/Aave.",
    returns: {
      registeredAssets: "Tableau des AssetConfig on-chain (NVDAc uniquement au lancement)",
      shortEnabled: "boolean (false)",
      aaveEnabled: "boolean (false)",
    },
  },
  {
    method: "GET",
    path: "/api/v1/vault/liquidity",
    category: "Vault",
    summary: "Liquidité disponible du Vault",
    description: "Retourne les soldes idle, Aave, réserve FIFO, disponible LONG, utilisation et APR.",
    returns: {
      idleUsdc: "string (6 déc.)",
      aaveSuppliedUsdc: "string (6 déc.)",
      aaveStatus: "'DISABLED' | 'ENABLED'",
      fifoReservedUsdc: "string (6 déc.)",
      availableForNewLongsUsdc: "string (6 déc.)",
      utilizationBps: "number",
      longAprBps: "number",
    },
  },
  {
    method: "GET",
    path: "/api/v1/vault/history",
    category: "Vault",
    summary: "Historique temporel du Vault et du prix LP",
    queryParams: {
      range: "'24H' | '7D' | '30D' | '90D' | 'ALL' (défaut: '7D')",
      interval: "'1h' | '1d' (défaut: '1h')",
    },
    description: "Séries temporelles indexées pour graphiques TVL, utilisation, APR et prix brkUSDC.",
    returns: {
      range: "Plage demandée",
      interval: "Granularité demandée",
      metrics: "Lignes de vault_metrics_history",
      lpPriceHistory: "Lignes de lp_price_history",
    },
  },
  {
    method: "GET",
    path: "/api/v1/vault/performance",
    category: "Vault",
    summary: "Performance du Vault LP",
    description: "Calcule le rendement depuis le premier snapshot indexé et expose l'APR LONG courant.",
    returns: {
      lpPrice18: "string (18 déc.)",
      lpPriceFormatted: "string",
      currentLongAprBps: "number",
      utilizationBps: "number",
      returnSinceInceptionPct: "number",
      aaveYieldStatus: "'DISABLED'",
    },
  },
  {
    method: "GET",
    path: "/api/v1/vault/holders",
    category: "Vault",
    summary: "Détenteurs de parts LP (brkUSDC)",
    queryParams: { limit: "number (défaut: 100)" },
    description: "Liste des adresses détenant un solde positif de brkUSDC indexé depuis les événements Transfer.",
    returns: {
      array: "Liste d'objets { chain_id, address, balance_shares, last_transfer_block, updated_at }",
    },
  },
  {
    method: "GET",
    path: "/api/v1/vault/operations",
    category: "Vault",
    summary: "Opérations historiques du Vault",
    queryParams: { limit: "number (défaut: 50)", offset: "number (défaut: 0)" },
    description: "Dépôts, retraits, prêts LONG et opérations indexées sur BrokexVault.",
    returns: {
      array: "Liste d'objets vault_operations (tx_hash, log_index, operation_type, assets_usdc, shares, ...)",
    },
  },
  {
    method: "GET",
    path: "/api/v1/vault/config",
    category: "Vault",
    summary: "Configuration complète du Vault et du protocole",
    description: "Adresses core, métadonnées tokens, FeeConfig, LongRateConfig, AaveConfig, feature flags.",
    returns: {
      contracts: "Adresses core découvertes",
      lpToken: "{ name, symbol, decimals }",
      usdc: "{ name, symbol, decimals }",
      protocolState: "Paramètres on-chain BrokexRegistry",
      featureFlags: "{ longEnabled, shortEnabled, aaveEnabled }",
    },
  },

  // FIFO
  {
    method: "GET",
    path: "/api/v1/fifo/overview",
    category: "FIFO",
    summary: "État global de la file de retrait FIFO",
    description: "Lit queueHead, queueTail, totalQueuedShares, queuedWithdrawalAssets directement sur BrokexVault.",
    returns: {
      authority: "'BrokexVault'",
      strictFifo: "true",
      queueHead: "string — ID de tête de file",
      queueTail: "string — prochain ID à attribuer",
      totalQueuedShares: "string (9 déc.)",
      queuedWithdrawalAssetsUsdc: "string (6 déc.)",
      totalUnclaimedUsdc: "string (6 déc.)",
      stats: "Compteurs SQLite (total, pending, partially_filled, completed)",
    },
  },
  {
    method: "GET",
    path: "/api/v1/fifo/queue",
    category: "FIFO",
    summary: "Liste des demandes dans la file FIFO",
    queryParams: { includeCompleted: "'true' | 'false' (défaut: 'false')" },
    description: "Retourne les requêtes FIFO avec leur position dans la file et le montant USDC restant estimé.",
    returns: {
      array: "Liste { request_id, owner, requested_shares, shares_remaining, assets_paid_usdc, status, queue_position, remaining_amount_usdc, ... }",
    },
  },
  {
    method: "GET",
    path: "/api/v1/fifo/queue/:id",
    category: "FIFO",
    summary: "Détail d'une requête FIFO et ses paiements partiels",
    pathParams: { id: "ID numérique de la requête FIFO" },
    description: "Retourne la requête et tout son historique de paiements partiels/complets.",
    returns: {
      request: "Objet fifo_requests",
      payments: "Tableau fifo_payment_history (shares_burned, assets_paid_usdc, tx_hash, ...)",
    },
  },
  {
    method: "GET",
    path: "/api/v1/fifo/history",
    category: "FIFO",
    summary: "Historique global des paiements FIFO",
    queryParams: { limit: "number (défaut: 50)", offset: "number (défaut: 0)" },
    description: "Liste chronologique inverse des règlements FIFO traités par BrokexVault.processWithdrawals.",
    returns: {
      array: "Tableau fifo_payment_history",
    },
  },
  {
    method: "GET",
    path: "/api/v1/fifo/stats",
    category: "FIFO",
    summary: "Statistiques agrégées de la file FIFO",
    description: "Compteurs des demandes en attente, partiellement remplies et complétées.",
    returns: {
      total_requests: "number",
      pending_count: "number",
      partially_filled_count: "number",
      completed_count: "number",
    },
  },
  {
    method: "GET",
    path: "/api/v1/fifo/wallet/:address",
    category: "FIFO",
    summary: "Demandes FIFO d'un wallet spécifique",
    pathParams: { address: "Adresse EVM (0x...)" },
    description: "Toutes les demandes FIFO créées par une adresse donnée.",
    returns: {
      array: "Tableau fifo_requests filtré par owner",
    },
  },

  // Trading
  {
    method: "GET",
    path: "/api/v1/trading/overview",
    category: "Trading",
    summary: "Vue globale du trading LONG (marchés, OI physique, compteurs)",
    description: "Retourne les flags LONG/SHORT, le nombre de positions/ordres actifs, et l'inventaire physique par marché.",
    returns: {
      chainId: "number",
      longEnabled: "boolean",
      shortEnabled: "boolean (false)",
      openLongPositionsCount: "number",
      activeOrdersCount: "number",
      recentLiquidationsCount: "number",
      markets: "Tableau { symbol, assetAddress, active, longEnabled, shortEnabled, riskPrice18, totalLongShares, totalBorrowedShares, freePhysicalShares }",
    },
  },
  {
    method: "GET",
    path: "/api/v1/trading/positions",
    category: "Trading",
    summary: "Positions ouvertes ou fermées (avec santé on-chain live)",
    queryParams: {
      status: "'OPEN' | 'CLOSED' | 'LIQUIDATED'",
      trader: "Adresse 0x...",
      asset: "Adresse token 0x...",
      direction: "'LONG' | 'SHORT' (SHORT renvoie disabled: true)",
    },
    description: "Enrichit chaque position LONG ouverte avec LongManager.getPosition() et getLongHealth() en direct.",
    returns: {
      disabled: "boolean (true si direction=SHORT tant que SHORT_ENABLED=false)",
      positions: "Tableau positions + { on_chain, health: { riskPrice18, positionValueUsdc, totalDebtUsdc, ltvBps, healthFactorWad, liquidationPrice18, liquidatable } }",
    },
    notes: ["Alias disponible sur GET /api/v1/positions"],
  },
  {
    method: "GET",
    path: "/api/v1/trading/positions/:id",
    category: "Trading",
    summary: "Détail d'une position (<trader>-<asset>)",
    pathParams: { id: "Format '<trader>-<asset>' ou '<trader>'" },
    description: "Retourne une position enrichie avec son état et sa santé on-chain.",
    returns: {
      position: "Objet position enrichi (404 si introuvable)",
    },
  },
  {
    method: "GET",
    path: "/api/v1/trading/orders",
    category: "Trading",
    summary: "Ordres on-chain (Limit Open/Close, Stop Loss, Take Profit)",
    queryParams: {
      status: "'ACTIVE' | 'EXECUTED' | 'CANCELLED' | 'EXPIRED'",
      trader: "Adresse 0x...",
      asset: "Adresse token 0x...",
      direction: "'LONG' | 'SHORT'",
    },
    description: "Liste des ordres indexés depuis BrokexRouter.",
    returns: {
      disabled: "boolean (true si direction=SHORT)",
      orders: "Tableau orders",
    },
    notes: ["Alias disponible sur GET /api/v1/orders"],
  },
  {
    method: "GET",
    path: "/api/v1/trading/orders/:id",
    category: "Trading",
    summary: "Détail d'un ordre on-chain par orderId",
    pathParams: { id: "orderId numérique" },
    description: "Retourne l'ordre correspondant depuis SQLite.",
    returns: {
      order: "Objet orders (404 si introuvable)",
    },
  },
  {
    method: "GET",
    path: "/api/v1/trading/history",
    category: "Trading",
    summary: "Historique des trades exécutés",
    queryParams: { trader: "Adresse 0x...", asset: "Adresse 0x...", limit: "number", offset: "number" },
    description: "Historique des ouvertures, augmentations, fermetures et PnL réalisés.",
    returns: {
      array: "Tableau trades",
    },
  },
  {
    method: "GET",
    path: "/api/v1/trading/liquidations",
    category: "Trading",
    summary: "Historique des liquidations",
    queryParams: { limit: "number (défaut: 50)", offset: "number (défaut: 0)" },
    description: "Toutes les liquidations indexées depuis LongManager.",
    returns: {
      array: "Tableau liquidations",
    },
    notes: ["Alias disponible sur GET /api/v1/liquidations"],
  },
  {
    method: "GET",
    path: "/api/v1/trading/asset/:asset",
    category: "Trading",
    summary: "Résumé trading et inventaire pour un actif donné",
    pathParams: { asset: "Symbole ('NVDAc') ou adresse token (0x...)" },
    description: "Retourne la config on-chain, le riskPrice18, l'inventaire physique, les positions et ordres ouverts.",
    returns: {
      symbol: "string",
      brokexAvailable: "boolean",
      longEnabled: "boolean",
      shortEnabled: "false",
      riskPrice18: "string | null",
      inventory: "{ totalLongShares, totalBorrowedShares, freePhysicalShares } | null",
      positions: "Tableau",
      orders: "Tableau",
    },
  },

  // Assets & Market Data
  {
    method: "GET",
    path: "/api/v1/assets",
    category: "Assets & Market Data",
    summary: "Univers des 8 actifs suivis (Brokex + Analytics externes)",
    description:
      "Expose NVDAc (disponible LONG sur Brokex) ainsi que AAPLc, MSFTc, GOOGLc, AMZNc, METAc, TSLAc et SPCXc (SpaceX, non coté publiquement, sans cotation Yahoo fabriquée).",
    returns: {
      array: "8 objets { symbol, underlyingTicker, companyName, isPublicEquity, brokexTrading, sources: { aerodromeOnChain, yahooQuote, geckoTerminalPool, dexScreenerPair } }",
    },
  },
  {
    method: "GET",
    path: "/api/v1/assets/:symbol",
    category: "Assets & Market Data",
    summary: "Détail d'un des 8 actifs suivis",
    pathParams: { symbol: "Ex: NVDAc, AAPLc, SPCXc, NVDA" },
    description: "Retourne le statut Brokex et les dernières données de chaque source séparée.",
    returns: {
      asset: "Objet actif complet (404 si inconnu)",
    },
  },
  {
    method: "GET",
    path: "/api/v1/market-data/:symbol",
    category: "Assets & Market Data",
    summary: "Données de marché multi-sources strictement séparées",
    pathParams: { symbol: "Ex: NVDAc, AAPLc, MSFTc, GOOGLc, AMZNc, METAc, TSLAc, SPCXc" },
    description:
      "Données analytiques uniquement (n'affectent jamais la NAV, la dette ou les liquidations). Chaque source est conservée séparément.",
    returns: {
      asset: "Métadonnées asset_metadata",
      note: "Avertissement de séparation comptable",
      sources: "{ aerodromeOnChain, yahoo: { quote, fundamentals, ohlcv5m, ohlcv1d }, geckoTerminal: { pool, ohlcv15m, ohlcv1h }, dexScreener }",
    },
  },
  {
    method: "GET",
    path: "/api/v1/activity",
    category: "Assets & Market Data",
    summary: "Flux d'activité global du protocole",
    queryParams: { limit: "number (défaut: 50)", offset: "number (défaut: 0)" },
    description: "Agrège événements blockchain récents, opérations Vault, trades et liquidations.",
    returns: {
      chainId: "number",
      recentEvents: "Tableau chain_events",
      vaultOperations: "Tableau vault_operations",
      trades: "Tableau trades",
      liquidations: "Tableau liquidations",
    },
  },

  // AI News
  {
    method: "GET",
    path: "/api/v1/news",
    category: "AI News",
    summary: "Journal d'actualités financières sourcées",
    queryParams: { limit: "number (défaut: 30)", offset: "number (défaut: 0)" },
    description: "Articles synthétisés à partir de SEC EDGAR, GDELT et RSS avec séparation faits / interprétation IA.",
    returns: {
      array: "Tableau news_articles",
    },
  },
  {
    method: "GET",
    path: "/api/v1/news/alerts",
    category: "AI News",
    summary: "Alertes financières importantes",
    queryParams: { limit: "number (défaut: 30)" },
    description: "Alertes HIGH/CRITICAL générées pour les 8 entreprises suivies.",
    returns: {
      array: "Tableau news_alerts",
    },
  },
  {
    method: "GET",
    path: "/api/v1/news/market",
    category: "AI News",
    summary: "Digest marché et dernières alertes",
    description: "Retourne le dernier résumé marché, les 10 dernières alertes et les 15 derniers articles.",
    returns: {
      summary: "news_summaries | null",
      alerts: "Tableau news_alerts",
      latestArticles: "Tableau news_articles",
    },
  },
  {
    method: "GET",
    path: "/api/v1/news/company/:ticker",
    category: "AI News",
    summary: "Actualités d'une entreprise suivie",
    pathParams: { ticker: "Ex: NVDA, AAPL, MSFT, GOOGL, AMZN, META, TSLA, SPCX" },
    queryParams: { limit: "number (défaut: 30)", offset: "number (défaut: 0)" },
    description: "Filtre les articles mentionnant le ticker demandé.",
    returns: {
      array: "Tableau news_articles",
    },
  },
  {
    method: "GET",
    path: "/api/v1/news/:id",
    category: "AI News",
    summary: "Détail d'un article avec ses sources et entités",
    pathParams: { id: "ID de l'article (ex: news-...)" },
    description: "Retourne l'article complet, les URLs sources datées et les entités détectées.",
    returns: {
      article: "Objet news_articles",
      sources: "Tableau news_sources (URLs originales)",
      entities: "Tableau news_entities",
    },
  },

  // Monitoring & Paymaster
  {
    method: "GET",
    path: "/api/v1/health",
    category: "Monitoring & Paymaster",
    summary: "Santé globale du système (alias /health et /api/v1/monitoring/overview)",
    description: "Vérifie RPC, WebSocket, SQLite WAL, Paymaster, Bundler, délai d'indexation et bots.",
    returns: {
      sameAs: "/api/v1/monitoring/overview",
    },
  },
  {
    method: "GET",
    path: "/api/v1/monitoring/overview",
    category: "Monitoring & Paymaster",
    summary: "Tableau de bord complet d'administration et de télémétrie",
    description:
      "Mesure en direct le bloc Base, le dernier bloc indexé, la latence RPC/WS, l'état SQLite, les contrats découverts, l'état des 3 bots et les statistiques Paymaster/UserOps.",
    returns: {
      timestamp: "number",
      chainId: "number (8453)",
      baseHeadBlock: "number",
      lastIndexedBlock: "number",
      indexingDelayBlocks: "number",
      health: "{ rpc, ws, sqlite, paymasterHealthy, bundlerHealthy }",
      discoveredContracts: "Adresses des 5 contrats + USDC + Treasury + Owner",
      activeMarketsCount: "number",
      bots: "{ orderExecutor, longLiquidation, fifoKeeper }",
      paymaster: "{ status, bundler, smartAccount, sponsorshipRejections, policyRejections, userOpSuccessRatePct, avgGasCostWei, failedTransactionsCount, lastSuccessfulLiquidation, lastSuccessfulOrderExecution }",
      websocketClients: "number",
      config: "Résumé sans secrets",
    },
  },
  {
    method: "GET",
    path: "/api/v1/monitoring/logs",
    category: "Monitoring & Paymaster",
    summary: "Logs structurés des bots et de l'indexer",
    queryParams: {
      limit: "number (défaut: 100)",
      bot: "'order-executor' | 'liquidation' | 'fifo' | 'indexer' | 'news'",
    },
    description: "Retourne les derniers logs enregistrés dans bot_logs.",
    returns: {
      array: "Tableau bot_logs",
    },
  },
  {
    method: "GET",
    path: "/api/v1/monitoring/providers",
    category: "Monitoring & Paymaster",
    summary: "État de santé des fournisseurs externes et RPC",
    description: "Retourne la table provider_health (base-rpc, aerodrome-onchain, yahoo-finance, geckoterminal, dexscreener, news-intelligence).",
    returns: {
      array: "Tableau provider_health",
    },
  },
  {
    method: "GET",
    path: "/api/v1/keeper/status",
    category: "Monitoring & Keeper",
    summary: "Statut unifié du Keeper (mode DIRECT ou PAYMASTER)",
    description:
      "Retourne le mode d'exécution actif (DIRECT | PAYMASTER), l'adresse EOA Keeper, le Smart Account (si applicable), le solde ETH, l'alerte de solde bas, le prix du gaz, les dépenses journalières et le budget restant, les compteurs de transactions, et l'éventuelle raison de blocage.",
    returns: {
      executionMode: "DIRECT | PAYMASTER",
      keeperEoaAddress: "0x...",
      smartAccountAddress: "0x... | null",
      ethBalanceWei: "string (wei)",
      ethBalanceFormatted: "string (ETH)",
      ethBalanceWarning: "boolean",
      ethBalanceTooLow: "boolean",
      canSign: "boolean",
      executionEnabled: "boolean",
      dryRun: "boolean",
      currentGasPriceWei: "string | null",
      dailyGasSpentWei: "string",
      dailyGasBudgetWei: "string",
      remainingDailyGasBudgetWei: "string",
      successfulTransactions: "number",
      failedTransactions: "number",
      pendingTransactions: "number",
      lastSuccessfulOrderExecution: "object | null",
      lastSuccessfulLiquidation: "object | null",
      lastSuccessfulFifoProcessing: "object | null",
      blockingReason: "string | null",
    },
  },
  {
    method: "GET",
    path: "/api/v1/keeper/operations",
    category: "Monitoring & Keeper",
    summary: "Historique unifié des transactions Keeper (DIRECT et PAYMASTER)",
    queryParams: {
      mode: "DIRECT | PAYMASTER (optionnel)",
      status: "PENDING | SUBMITTED | SUCCESS | REVERTED | FAILED | REJECTED | DRY_RUN | DROPPED (optionnel)",
      limit: "number (défaut: 50, max: 200)",
      offset: "number (défaut: 0)",
    },
    description: "Liste unifiée des transactions directes EOA et des UserOperations sponsorisées stockées dans SQLite.",
    returns: {
      array: "Tableau keeper_transactions",
    },
  },
  {
    method: "GET",
    path: "/api/v1/paymaster/status",
    category: "Monitoring & Paymaster",
    summary: "Statut détaillé Coinbase Smart Account, Paymaster, Bundler & Politique",
    description: "Expose l'adresse Smart Account, EntryPoint vérifié, compatibilité Bundler, allowlist des sélecteurs et compteurs.",
    returns: {
      smartAccount: "{ address, signerAddress, entryPointAddress, entryPointVersion, isDeployed, canSign }",
      paymaster: "{ enabled, required, configured, healthy, endpointVerified, lastCheckedAt }",
      bundler: "{ configured, healthy, chainId, supportedEntryPoints, compatibleWithCoinbaseSmartWallet }",
      policyAllowlist: "Liste des fonctions autorisées (executeOrder, liquidateLong, processWithdrawals)",
      stats: "Statistiques SQLite des sponsorisations et coûts de gaz",
    },
  },
  {
    method: "GET",
    path: "/api/v1/paymaster/operations",
    category: "Monitoring & Paymaster",
    summary: "Historique des UserOperations Keeper",
    queryParams: { limit: "number (défaut: 50)" },
    description: "Liste des UserOperations (DRY_RUN, PENDING, SUBMITTED, SUCCESS, REVERTED, FAILED).",
    returns: {
      array: "Tableau user_operations",
    },
  },
  {
    method: "GET",
    path: "/api/v1/bots/status",
    category: "Monitoring & Paymaster",
    summary: "État en direct des 3 bots Keepers",
    description: "Statut d'exécution, dry-run, dernier passage et compteurs pour OrderExecutor, LongLiquidation et FifoKeeper.",
    returns: {
      orderExecutor: "WorkerStatusSnapshot",
      longLiquidation: "WorkerStatusSnapshot",
      fifoKeeper: "WorkerStatusSnapshot",
    },
  },
];

export const WEBSOCKET_EVENTS_CATALOG = [
  { topic: "vault:update", description: "Mise à jour de la NAV, liquidité ou dépôts/retraits du Vault" },
  { topic: "fifo:update", description: "Nouvelle demande FIFO ou traitement partiel/complet en tête de file" },
  { topic: "position:update", description: "Ouverture, augmentation, fermeture ou ajout de marge sur position LONG" },
  { topic: "order:new", description: "Création d'un ordre on-chain sur BrokexRouter" },
  { topic: "order:executed", description: "Exécution d'un ordre Limit, Stop Loss ou Take Profit" },
  { topic: "order:cancelled", description: "Annulation ou nettoyage d'un ordre" },
  { topic: "liquidation:new", description: "Liquidation on-chain d'une position" },
  { topic: "activity:new", description: "Nouvel événement d'activité protocole" },
  { topic: "market:quote:update", description: "Mise à jour d'une cotation Yahoo Finance (actions cotées)" },
  { topic: "market:pool:update", description: "Mise à jour on-chain d'une pool Aerodrome CL (spot, TWAP, Chainlink, liquidité)" },
  { topic: "news:new", description: "Nouvel article financier sourcé publié" },
  { topic: "news:alert", description: "Alerte financière importante (importance >= 75)" },
  { topic: "keeper:status", description: "Mise à jour d'état unifié du Keeper (mode, solde ETH, gaz, blocages)" },
  { topic: "paymaster:status", description: "Changement d'état du Paymaster / Bundler" },
  { topic: "paymaster:operation", description: "Nouvelle UserOperation (DRY_RUN, SUCCESS ou REVERTED)" },
  { topic: "bot:status", description: "Mise à jour d'état d'un worker Keeper" },
  { topic: "system:health", description: "Snapshot périodique de santé système" },
];

export function buildApiDocsPayload(cfg: AppConfig, protocol: DiscoveredProtocol | null) {
  return {
    apiVersion: "v1",
    service: "brokex-v1-backend",
    chainId: cfg.BASE_CHAIN_ID,
    baseUrl: "https://api.brokex.trade",
    websocketUrl: "wss://api.brokex.trade/ws",
    websocketProtocol: {
      subscribeMessage: {
        action: "subscribe",
        topics: ["vault:update", "position:update", "order:executed", "market:pool:update", "news:alert"],
      },
      unsubscribeMessage: { action: "unsubscribe" },
    },
    conventions: {
      financialValuesEncoding: "Exact base-10 integer strings (no floating-point rounding)",
      decimals: {
        USDC: 6,
        brkUSDC: 9,
        tokenizedStocks: 8,
        price18: 18,
        longDebtIndexRay: 27,
        bps: "10000 = 100%",
      },
      navAuthority: "BrokexVault.totalAssets() — external market data never affects NAV or liquidations",
    },
    protocolScope: {
      longEnabled: cfg.LONG_ENABLED,
      shortEnabled: cfg.SHORT_ENABLED,
      aaveEnabled: cfg.AAVE_ENABLED,
      botDryRun: cfg.BOT_DRY_RUN,
      botExecutionEnabled: cfg.BOT_EXECUTION_ENABLED,
      paymasterEnabled: cfg.PAYMASTER_ENABLED,
      paymasterRequired: cfg.PAYMASTER_REQUIRED,
    },
    discoveredContracts: protocol?.contracts ?? null,
    endpointsCount: API_ENDPOINTS_CATALOG.length,
    endpoints: API_ENDPOINTS_CATALOG,
    websocketEventsCount: WEBSOCKET_EVENTS_CATALOG.length,
    websocketEvents: WEBSOCKET_EVENTS_CATALOG,
  };
}
