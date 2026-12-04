import type { PublicClient } from "viem";
import type { DiscoveredProtocol } from "../../blockchain/discovery/index.js";
import { TRACKED_ASSETS, type AppConfig } from "../../config/index.js";
import type { Repositories } from "../../database/repositories/index.js";
import type { Logger } from "../../utils/logger.js";
import type { RealtimeEventBus } from "../../websocket/index.js";
import { syncAerodromeOnChainForAsset } from "./aerodrome.js";
import { syncDexScreenerForAsset } from "./dexscreener.js";
import { syncGeckoTerminalForAsset } from "./geckoterminal.js";
import { syncYahooForAsset } from "./yahoo.js";

export class MarketDataService {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private syncing = false;

  constructor(
    private readonly client: PublicClient,
    private readonly protocol: DiscoveredProtocol | null,
    private readonly cfg: AppConfig,
    private readonly repos: Repositories,
    private readonly bus: RealtimeEventBus,
    private readonly logger: Logger
  ) {}

  start() {
    if (this.running) return;
    this.running = true;
    void this.syncAll();
    this.timer = setInterval(() => {
      void this.syncAll();
    }, this.cfg.MARKET_DATA_POLL_INTERVAL_MS);
  }

  stop() {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
  }

  async syncAll(): Promise<void> {
    if (this.syncing) return;
    this.syncing = true;
    try {
      for (const asset of TRACKED_ASSETS) {
        const tasks: Promise<unknown>[] = [
          syncAerodromeOnChainForAsset(
            this.client,
            this.cfg.BASE_CHAIN_ID,
            asset,
            this.protocol,
            this.repos.marketData,
            this.repos.infra
          ).then((snap) => {
            if (snap) {
              this.bus.broadcast("market:pool:update", {
                symbol: asset.symbol,
                poolAddress: snap.poolAddress,
                spotPrice18: snap.spotPrice18.toString(),
                twapPrice18: snap.twapPrice18?.toString() ?? null,
                chainlinkPrice18: snap.chainlinkPrice18?.toString() ?? null,
                liquidity: snap.liquidity.toString(),
              });
            }
          }),
        ];

        if (this.cfg.YAHOO_ENABLED && asset.isPublicEquity) {
          tasks.push(
            syncYahooForAsset(asset, this.repos.marketData, this.repos.infra).then((ok) => {
              if (ok && asset.yahooTicker) {
                const quote = this.repos.marketData.getLatestYahooQuote(asset.yahooTicker);
                this.bus.broadcast("market:quote:update", {
                  symbol: asset.symbol,
                  ticker: asset.yahooTicker,
                  yahooQuote: quote,
                });
              }
            })
          );
        }

        if (this.cfg.GECKOTERMINAL_ENABLED && asset.poolAddress) {
          tasks.push(syncGeckoTerminalForAsset(asset, this.repos.marketData, this.repos.infra));
        }

        if (this.cfg.DEXSCREENER_ENABLED && (asset.poolAddress || asset.assetAddress)) {
          tasks.push(syncDexScreenerForAsset(asset, this.repos.marketData, this.repos.infra));
        }

        await Promise.allSettled(tasks);
      }
    } catch (err) {
      this.logger.warn({ err }, "MarketDataService syncAll error");
    } finally {
      this.syncing = false;
    }
  }

  getAssetMarketData(symbolOrTicker: string) {
    const meta = this.repos.marketData.getAssetBySymbol(symbolOrTicker);
    if (!meta) return null;

    const ticker = String(meta.underlying_ticker);
    const symbol = String(meta.symbol);
    const isPublic = Number(meta.is_public_equity) === 1;
    const poolAddr = meta.pool_address ? String(meta.pool_address) : null;

    return {
      asset: meta,
      note: "External market data is for analytics only and never affects Brokex NAV, debt, or liquidations.",
      sources: {
        aerodromeOnChain: this.repos.marketData.getLatestAerodromeSnapshot(symbol) ?? null,
        yahoo: isPublic
          ? {
              quote: this.repos.marketData.getLatestYahooQuote(ticker) ?? null,
              fundamentals: this.repos.marketData.getYahooFundamentals(ticker) ?? null,
              ohlcv5m: this.repos.marketData.getYahooOhlcv(ticker, "5m", 120),
              ohlcv1d: this.repos.marketData.getYahooOhlcv(ticker, "1d", 120),
            }
          : {
              available: false,
              reason: `${meta.company_name} is privately held and not publicly listed on Yahoo Finance`,
            },
        geckoTerminal: poolAddr
          ? {
              pool: this.repos.marketData.getGeckoPool(poolAddr) ?? null,
              ohlcv15m: this.repos.marketData.getGeckoOhlcv(poolAddr, "15m", 120),
              ohlcv1h: this.repos.marketData.getGeckoOhlcv(poolAddr, "1h", 120),
            }
          : null,
        dexScreener: poolAddr ? this.repos.marketData.getDexScreenerPair(poolAddr) ?? null : null,
      },
    };
  }
}
