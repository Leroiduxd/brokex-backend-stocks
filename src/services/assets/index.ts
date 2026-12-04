import type { DiscoveredProtocol } from "../../blockchain/discovery/index.js";
import type { AppConfig } from "../../config/index.js";
import type { Repositories } from "../../database/repositories/index.js";

export class AssetsService {
  constructor(
    private readonly protocol: DiscoveredProtocol | null,
    private readonly cfg: AppConfig,
    private readonly repos: Repositories
  ) {}

  getAllAssets() {
    const rows = this.repos.marketData.getAllAssets() as Array<Record<string, unknown>>;
    return rows.map((row) => {
      const symbol = String(row.symbol);
      const discovered = this.protocol?.assets.find(
        (a) => a.symbol.toLowerCase() === symbol.toLowerCase()
      );
      const isBrokexLongAvailable = discovered
        ? discovered.active && this.cfg.LONG_ENABLED
        : Number(row.brokex_registered) === 1 && Number(row.brokex_active) === 1 && this.cfg.LONG_ENABLED;

      const yahooQuote = this.repos.marketData.getLatestYahooQuote(String(row.underlying_ticker));
      const geckoPool = row.pool_address
        ? this.repos.marketData.getGeckoPool(String(row.pool_address))
        : null;
      const dexPair = row.pool_address
        ? this.repos.marketData.getDexScreenerPair(String(row.pool_address))
        : null;
      const aeroSnap = this.repos.marketData.getLatestAerodromeSnapshot(symbol);

      return {
        symbol,
        underlyingTicker: row.underlying_ticker,
        companyName: row.company_name,
        isPublicEquity: Number(row.is_public_equity) === 1,
        assetAddress: row.asset_address,
        poolAddress: row.pool_address,
        chainlinkFeed: row.chainlink_feed,
        assetDecimals: row.asset_decimals,
        brokexTrading: {
          registered: Boolean(discovered) || Number(row.brokex_registered) === 1,
          availableForTrading: isBrokexLongAvailable,
          longEnabled: isBrokexLongAvailable,
          shortEnabled: false, // Enforced disabled in V1
          unavailableReason: isBrokexLongAvailable
            ? null
            : "Market not enabled on Brokex V1 (initial deployment is NVDAc LONG only); external analytics available",
        },
        // Strictly separated price sources
        sources: {
          aerodromeOnChain: aeroSnap ?? null,
          yahooQuote: Number(row.is_public_equity) === 1 ? yahooQuote ?? null : null,
          geckoTerminalPool: geckoPool ?? null,
          dexScreenerPair: dexPair ?? null,
        },
      };
    });
  }

  getAssetBySymbol(symbol: string) {
    const all = this.getAllAssets();
    return (
      all.find(
        (a) =>
          a.symbol.toLowerCase() === symbol.toLowerCase() ||
          String(a.underlyingTicker).toLowerCase() === symbol.toLowerCase()
      ) ?? null
    );
  }
}
