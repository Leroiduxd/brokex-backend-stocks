import type { SqliteDb } from "../index.js";
import type { AerodromePoolState } from "../../blockchain/readers/index.js";

export class MarketDataRepository {
  constructor(private readonly db: SqliteDb) {}

  getAllAssets() {
    return this.db.prepare("SELECT * FROM asset_metadata ORDER BY brokex_registered DESC, symbol ASC").all();
  }

  getAssetBySymbol(symbol: string) {
    return this.db
      .prepare("SELECT * FROM asset_metadata WHERE LOWER(symbol) = LOWER(?) OR LOWER(underlying_ticker) = LOWER(?)")
      .get(symbol, symbol) as Record<string, unknown> | undefined;
  }

  upsertYahooQuote(quote: {
    ticker: string;
    price: number | null;
    previousClose: number | null;
    openPrice: number | null;
    dayHigh: number | null;
    dayLow: number | null;
    changeAbs: number | null;
    changePct: number | null;
    volume: number | null;
    avgVolume: number | null;
    fiftyTwoWeekHigh: number | null;
    fiftyTwoWeekLow: number | null;
    marketCap: number | null;
    marketState: string | null;
    currency: string | null;
    rawJson: string;
  }) {
    this.db
      .prepare(
        `INSERT INTO yahoo_quotes (
          ticker, price, previous_close, open_price, day_high, day_low, change_abs, change_pct,
          volume, avg_volume, fifty_two_week_high, fifty_two_week_low, market_cap, market_state,
          currency, raw_json, fetched_at
        ) VALUES (
          @ticker, @price, @previousClose, @openPrice, @dayHigh, @dayLow, @changeAbs, @changePct,
          @volume, @avgVolume, @fiftyTwoWeekHigh, @fiftyTwoWeekLow, @marketCap, @marketState,
          @currency, @rawJson, @fetchedAt
        )
        ON CONFLICT(ticker) DO UPDATE SET
          price = excluded.price,
          previous_close = excluded.previous_close,
          open_price = excluded.open_price,
          day_high = excluded.day_high,
          day_low = excluded.day_low,
          change_abs = excluded.change_abs,
          change_pct = excluded.change_pct,
          volume = excluded.volume,
          avg_volume = excluded.avg_volume,
          fifty_two_week_high = excluded.fifty_two_week_high,
          fifty_two_week_low = excluded.fifty_two_week_low,
          market_cap = excluded.market_cap,
          market_state = excluded.market_state,
          currency = excluded.currency,
          raw_json = excluded.raw_json,
          fetched_at = excluded.fetched_at`
      )
      .run({ ...quote, fetchedAt: Math.floor(Date.now() / 1000) });
  }

  upsertYahooOhlcv(
    ticker: string,
    timeframe: string,
    candles: Array<{ ts: number; open: number; high: number; low: number; close: number; volume: number }>
  ) {
    const stmt = this.db.prepare(
      `INSERT INTO yahoo_ohlcv (ticker, timeframe, candle_ts, open, high, low, close, volume)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(ticker, timeframe, candle_ts) DO UPDATE SET
         open = excluded.open, high = excluded.high, low = excluded.low,
         close = excluded.close, volume = excluded.volume`
    );
    const tx = this.db.transaction(() => {
      for (const c of candles) {
        stmt.run(ticker, timeframe, c.ts, c.open, c.high, c.low, c.close, c.volume);
      }
    });
    tx();
  }

  upsertYahooFundamentals(data: {
    ticker: string;
    marketCap: number | null;
    enterpriseValue: number | null;
    trailingPe: number | null;
    forwardPe: number | null;
    epsTrailing: number | null;
    epsForward: number | null;
    revenueTtm: number | null;
    profitMargins: number | null;
    dividendYield: number | null;
    earningsJson: string;
    dividendsJson: string;
    splitsJson: string;
    rawJson: string;
  }) {
    this.db
      .prepare(
        `INSERT INTO yahoo_fundamentals (
          ticker, market_cap, enterprise_value, trailing_pe, forward_pe, eps_trailing,
          eps_forward, revenue_ttm, profit_margins, dividend_yield, earnings_json,
          dividends_json, splits_json, raw_json, fetched_at
        ) VALUES (
          @ticker, @marketCap, @enterpriseValue, @trailingPe, @forwardPe, @epsTrailing,
          @epsForward, @revenueTtm, @profitMargins, @dividendYield, @earningsJson,
          @dividendsJson, @splitsJson, @rawJson, @fetchedAt
        )
        ON CONFLICT(ticker) DO UPDATE SET
          market_cap = excluded.market_cap,
          enterprise_value = excluded.enterprise_value,
          trailing_pe = excluded.trailing_pe,
          forward_pe = excluded.forward_pe,
          eps_trailing = excluded.eps_trailing,
          eps_forward = excluded.eps_forward,
          revenue_ttm = excluded.revenue_ttm,
          profit_margins = excluded.profit_margins,
          dividend_yield = excluded.dividend_yield,
          earnings_json = excluded.earnings_json,
          dividends_json = excluded.dividends_json,
          splits_json = excluded.splits_json,
          raw_json = excluded.raw_json,
          fetched_at = excluded.fetched_at`
      )
      .run({ ...data, fetchedAt: Math.floor(Date.now() / 1000) });
  }

  upsertGeckoPool(data: {
    poolAddress: string;
    symbol: string;
    priceUsd: number | null;
    reserveUsd: number | null;
    volume24hUsd: number | null;
    txCount24h: number | null;
    priceChange24hPct: number | null;
    rawJson: string;
  }) {
    this.db
      .prepare(
        `INSERT INTO gecko_pool_data (
          pool_address, symbol, network, price_usd, reserve_usd, volume_24h_usd,
          tx_count_24h, price_change_24h_pct, raw_json, fetched_at
        ) VALUES (@poolAddress, @symbol, 'base', @priceUsd, @reserveUsd, @volume24hUsd, @txCount24h, @priceChange24hPct, @rawJson, @fetchedAt)
        ON CONFLICT(pool_address) DO UPDATE SET
          price_usd = excluded.price_usd,
          reserve_usd = excluded.reserve_usd,
          volume_24h_usd = excluded.volume_24h_usd,
          tx_count_24h = excluded.tx_count_24h,
          price_change_24h_pct = excluded.price_change_24h_pct,
          raw_json = excluded.raw_json,
          fetched_at = excluded.fetched_at`
      )
      .run({ ...data, poolAddress: data.poolAddress.toLowerCase(), fetchedAt: Math.floor(Date.now() / 1000) });
  }

  upsertGeckoOhlcv(
    poolAddress: string,
    timeframe: string,
    candles: Array<{ ts: number; open: number; high: number; low: number; close: number; volume: number }>
  ) {
    const stmt = this.db.prepare(
      `INSERT INTO gecko_ohlcv (pool_address, timeframe, candle_ts, open, high, low, close, volume_usd)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(pool_address, timeframe, candle_ts) DO UPDATE SET
         open = excluded.open, high = excluded.high, low = excluded.low,
         close = excluded.close, volume_usd = excluded.volume_usd`
    );
    const addr = poolAddress.toLowerCase();
    const tx = this.db.transaction(() => {
      for (const c of candles) {
        stmt.run(addr, timeframe, c.ts, c.open, c.high, c.low, c.close, c.volume);
      }
    });
    tx();
  }

  upsertDexScreenerPair(data: {
    pairAddress: string;
    symbol: string;
    dexId: string;
    priceUsd: number | null;
    priceNative: number | null;
    liquidityUsd: number | null;
    fdv: number | null;
    marketCap: number | null;
    volumeM5: number | null;
    volumeH1: number | null;
    volumeH6: number | null;
    volumeH24: number | null;
    buysM5: number | null;
    sellsM5: number | null;
    buysH1: number | null;
    sellsH1: number | null;
    buysH6: number | null;
    sellsH6: number | null;
    buysH24: number | null;
    sellsH24: number | null;
    priceChangeM5: number | null;
    priceChangeH1: number | null;
    priceChangeH6: number | null;
    priceChangeH24: number | null;
    rawJson: string;
  }) {
    this.db
      .prepare(
        `INSERT INTO dexscreener_pairs (
          pair_address, symbol, dex_id, price_usd, price_native, liquidity_usd, fdv, market_cap,
          volume_m5, volume_h1, volume_h6, volume_h24,
          buys_m5, sells_m5, buys_h1, sells_h1, buys_h6, sells_h6, buys_h24, sells_h24,
          price_change_m5, price_change_h1, price_change_h6, price_change_h24, raw_json, fetched_at
        ) VALUES (
          @pairAddress, @symbol, @dexId, @priceUsd, @priceNative, @liquidityUsd, @fdv, @marketCap,
          @volumeM5, @volumeH1, @volumeH6, @volumeH24,
          @buysM5, @sellsM5, @buysH1, @sellsH1, @buysH6, @sellsH6, @buysH24, @sellsH24,
          @priceChangeM5, @priceChangeH1, @priceChangeH6, @priceChangeH24, @rawJson, @fetchedAt
        )
        ON CONFLICT(pair_address) DO UPDATE SET
          price_usd = excluded.price_usd,
          price_native = excluded.price_native,
          liquidity_usd = excluded.liquidity_usd,
          fdv = excluded.fdv,
          market_cap = excluded.market_cap,
          volume_m5 = excluded.volume_m5,
          volume_h1 = excluded.volume_h1,
          volume_h6 = excluded.volume_h6,
          volume_h24 = excluded.volume_h24,
          buys_m5 = excluded.buys_m5,
          sells_m5 = excluded.sells_m5,
          buys_h1 = excluded.buys_h1,
          sells_h1 = excluded.sells_h1,
          buys_h6 = excluded.buys_h6,
          sells_h6 = excluded.sells_h6,
          buys_h24 = excluded.buys_h24,
          sells_h24 = excluded.sells_h24,
          price_change_m5 = excluded.price_change_m5,
          price_change_h1 = excluded.price_change_h1,
          price_change_h6 = excluded.price_change_h6,
          price_change_h24 = excluded.price_change_h24,
          raw_json = excluded.raw_json,
          fetched_at = excluded.fetched_at`
      )
      .run({ ...data, pairAddress: data.pairAddress.toLowerCase(), fetchedAt: Math.floor(Date.now() / 1000) });
  }

  insertAerodromeSnapshot(chainId: number, symbol: string, twapWindowSeconds: number, snap: AerodromePoolState) {
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO aerodrome_pool_snapshots (
            chain_id, symbol, pool_address, block_number, timestamp, sqrt_price_x96, tick,
            liquidity, observation_cardinality, unlocked, spot_price_18, twap_price_18,
            twap_available, chainlink_price_18, chainlink_updated_at, risk_price_18
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          chainId,
          symbol,
          snap.poolAddress.toLowerCase(),
          snap.blockNumber,
          snap.timestamp,
          snap.sqrtPriceX96.toString(),
          snap.tick,
          snap.liquidity.toString(),
          snap.observationCardinality,
          snap.unlocked ? 1 : 0,
          snap.spotPrice18.toString(),
          snap.twapPrice18?.toString() ?? null,
          snap.twapAvailable ? 1 : 0,
          snap.chainlinkPrice18?.toString() ?? null,
          snap.chainlinkUpdatedAt,
          snap.riskPrice18?.toString() ?? null
        );

      if (snap.twapAvailable && snap.twapPrice18 !== null) {
        this.db
          .prepare(
            `INSERT INTO aerodrome_twap_history (
              chain_id, symbol, pool_address, block_number, timestamp,
              twap_window_seconds, twap_price_18, spot_price_18, chainlink_price_18
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            chainId,
            symbol,
            snap.poolAddress.toLowerCase(),
            snap.blockNumber,
            snap.timestamp,
            twapWindowSeconds,
            snap.twapPrice18.toString(),
            snap.spotPrice18.toString(),
            snap.chainlinkPrice18?.toString() ?? null
          );
      }
    });
    tx();
  }

  getLatestYahooQuote(ticker: string) {
    return this.db.prepare("SELECT * FROM yahoo_quotes WHERE UPPER(ticker) = UPPER(?)").get(ticker);
  }

  getYahooFundamentals(ticker: string) {
    return this.db.prepare("SELECT * FROM yahoo_fundamentals WHERE UPPER(ticker) = UPPER(?)").get(ticker);
  }

  getYahooOhlcv(ticker: string, timeframe: string, limit = 200) {
    return this.db
      .prepare(
        `SELECT * FROM yahoo_ohlcv WHERE UPPER(ticker) = UPPER(?) AND timeframe = ?
         ORDER BY candle_ts DESC LIMIT ?`
      )
      .all(ticker, timeframe, limit)
      .reverse();
  }

  getGeckoPool(symbolOrPool: string) {
    return this.db
      .prepare("SELECT * FROM gecko_pool_data WHERE LOWER(symbol) = LOWER(?) OR LOWER(pool_address) = LOWER(?)")
      .get(symbolOrPool, symbolOrPool);
  }

  getGeckoOhlcv(poolAddress: string, timeframe: string, limit = 200) {
    return this.db
      .prepare(
        `SELECT * FROM gecko_ohlcv WHERE LOWER(pool_address) = LOWER(?) AND timeframe = ?
         ORDER BY candle_ts DESC LIMIT ?`
      )
      .all(poolAddress, timeframe, limit)
      .reverse();
  }

  getDexScreenerPair(symbolOrPair: string) {
    return this.db
      .prepare("SELECT * FROM dexscreener_pairs WHERE LOWER(symbol) = LOWER(?) OR LOWER(pair_address) = LOWER(?)")
      .get(symbolOrPair, symbolOrPair);
  }

  getLatestAerodromeSnapshot(symbol: string) {
    return this.db
      .prepare(
        `SELECT * FROM aerodrome_pool_snapshots WHERE LOWER(symbol) = LOWER(?)
         ORDER BY id DESC LIMIT 1`
      )
      .get(symbol) as Record<string, unknown> | undefined;
  }
}
