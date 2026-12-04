import { createRequire } from "node:module";
import type { MarketDataRepository } from "../../database/repositories/marketDataRepo.js";
import type { InfraRepository } from "../../database/repositories/infraRepo.js";
import type { TrackedAssetDefinition } from "../../config/index.js";

interface YahooClientLike {
  quote(ticker: string): Promise<Record<string, any>>;
  quoteSummary(ticker: string, opts: { modules: string[] }): Promise<Record<string, any>>;
  chart(
    ticker: string,
    opts: { period1: Date; interval: string }
  ): Promise<{ quotes?: Array<Record<string, any>> }>;
}

const require = createRequire(import.meta.url);
const mod = require("yahoo-finance2") as { default: new (opts?: { suppressNotices?: string[] }) => YahooClientLike };
const yf = new mod.default({ suppressNotices: ["yahooSurvey"] });

export async function syncYahooForAsset(
  asset: TrackedAssetDefinition,
  marketRepo: MarketDataRepository,
  infraRepo: InfraRepository
): Promise<boolean> {
  // SpaceX is privately held; never fabricate a Yahoo stock quote
  if (!asset.isPublicEquity || !asset.yahooTicker) {
    return false;
  }

  const ticker = asset.yahooTicker;
  const start = Date.now();
  try {
    const [quote, summary, chart5m, chart1d] = await Promise.all([
      yf.quote(ticker),
      yf
        .quoteSummary(ticker, {
          modules: [
            "summaryDetail",
            "defaultKeyStatistics",
            "financialData",
            "earnings",
            "calendarEvents",
          ],
        })
        .catch((): null => null),
      yf
        .chart(ticker, {
          period1: new Date(Date.now() - 5 * 24 * 3600 * 1000),
          interval: "5m",
        })
        .catch((): null => null),
      yf
        .chart(ticker, {
          period1: new Date(Date.now() - 365 * 24 * 3600 * 1000),
          interval: "1d",
        })
        .catch((): null => null),
    ]);

    marketRepo.upsertYahooQuote({
      ticker,
      price: quote.regularMarketPrice ?? null,
      previousClose: quote.regularMarketPreviousClose ?? null,
      openPrice: quote.regularMarketOpen ?? null,
      dayHigh: quote.regularMarketDayHigh ?? null,
      dayLow: quote.regularMarketDayLow ?? null,
      changeAbs: quote.regularMarketChange ?? null,
      changePct: quote.regularMarketChangePercent ?? null,
      volume: quote.regularMarketVolume ?? null,
      avgVolume: quote.averageDailyVolume3Month ?? null,
      fiftyTwoWeekHigh: quote.fiftyTwoWeekHigh ?? null,
      fiftyTwoWeekLow: quote.fiftyTwoWeekLow ?? null,
      marketCap: quote.marketCap ?? null,
      marketState: quote.marketState ?? null,
      currency: quote.currency ?? null,
      rawJson: JSON.stringify(quote),
    });

    if (summary) {
      const sd = summary.summaryDetail;
      const ks = summary.defaultKeyStatistics;
      const fd = summary.financialData;
      marketRepo.upsertYahooFundamentals({
        ticker,
        marketCap: quote.marketCap ?? sd?.marketCap ?? null,
        enterpriseValue: ks?.enterpriseValue ?? null,
        trailingPe: quote.trailingPE ?? sd?.trailingPE ?? null,
        forwardPe: quote.forwardPE ?? sd?.forwardPE ?? ks?.forwardPE ?? null,
        epsTrailing: quote.epsTrailingTwelveMonths ?? ks?.trailingEps ?? null,
        epsForward: ks?.forwardEps ?? null,
        revenueTtm: fd?.totalRevenue ?? null,
        profitMargins: fd?.profitMargins ?? ks?.profitMargins ?? null,
        dividendYield: sd?.dividendYield ?? null,
        earningsJson: JSON.stringify(summary.earnings ?? {}),
        dividendsJson: JSON.stringify({
          dividendRate: sd?.dividendRate ?? null,
          dividendYield: sd?.dividendYield ?? null,
          exDividendDate: summary.calendarEvents?.exDividendDate ?? null,
        }),
        splitsJson: JSON.stringify({
          lastSplitFactor: ks?.lastSplitFactor ?? null,
          lastSplitDate: ks?.lastSplitDate ?? null,
        }),
        rawJson: JSON.stringify(summary),
      });
    }

    const storeChart = (tf: string, c: { quotes?: Array<Record<string, any>> } | null) => {
      if (!c?.quotes?.length) return;
      const candles = c.quotes
        .filter((q: Record<string, any>) => q.open != null && q.high != null && q.low != null && q.close != null)
        .map((q: Record<string, any>) => ({
          ts: Math.floor(new Date(q.date).getTime() / 1000),
          open: Number(q.open),
          high: Number(q.high),
          low: Number(q.low),
          close: Number(q.close),
          volume: Number(q.volume ?? 0),
        }));
      if (candles.length > 0) marketRepo.upsertYahooOhlcv(ticker, tf, candles);
    };

    storeChart("5m", chart5m);
    storeChart("1d", chart1d);

    infraRepo.recordProviderHealth({
      providerName: "yahoo-finance",
      status: "HEALTHY",
      latencyMs: Date.now() - start,
    });
    return true;
  } catch (err) {
    infraRepo.recordProviderHealth({
      providerName: "yahoo-finance",
      status: "DEGRADED",
      latencyMs: Date.now() - start,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}
