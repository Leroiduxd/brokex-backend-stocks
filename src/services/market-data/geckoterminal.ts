import type { MarketDataRepository } from "../../database/repositories/marketDataRepo.js";
import type { InfraRepository } from "../../database/repositories/infraRepo.js";
import type { TrackedAssetDefinition } from "../../config/index.js";

const BASE_GECKO_API = "https://api.geckoterminal.com/api/v2";

async function fetchJson<T>(url: string): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`GeckoTerminal HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timeout);
  }
}

export async function syncGeckoTerminalForAsset(
  asset: TrackedAssetDefinition,
  marketRepo: MarketDataRepository,
  infraRepo: InfraRepository
): Promise<boolean> {
  if (!asset.poolAddress) return false;
  const start = Date.now();
  const poolAddr = asset.poolAddress.toLowerCase();

  try {
    const poolRes = await fetchJson<{
      data?: {
        attributes?: {
          base_token_price_usd?: string;
          reserve_in_usd?: string;
          volume_usd?: { h24?: string };
          transactions?: { h24?: { buys?: number; sells?: number } };
          price_change_percentage?: { h24?: string };
        };
      };
    }>(`${BASE_GECKO_API}/networks/base/pools/${poolAddr}`);

    const attr = poolRes.data?.attributes;
    if (attr) {
      const buys = attr.transactions?.h24?.buys ?? 0;
      const sells = attr.transactions?.h24?.sells ?? 0;
      marketRepo.upsertGeckoPool({
        poolAddress: poolAddr,
        symbol: asset.symbol,
        priceUsd: attr.base_token_price_usd ? Number(attr.base_token_price_usd) : null,
        reserveUsd: attr.reserve_in_usd ? Number(attr.reserve_in_usd) : null,
        volume24hUsd: attr.volume_usd?.h24 ? Number(attr.volume_usd.h24) : null,
        txCount24h: buys + sells,
        priceChange24hPct: attr.price_change_percentage?.h24 ? Number(attr.price_change_percentage.h24) : null,
        rawJson: JSON.stringify(poolRes),
      });
    }

    // Fetch 15m and 1h OHLCV candles
    for (const [tfLabel, pathSeg, agg] of [
      ["15m", "minute", 15],
      ["1h", "hour", 1],
    ] as const) {
      const ohlcvRes = await fetchJson<{
        data?: { attributes?: { ohlcv_list?: Array<[number, number, number, number, number, number]> } };
      }>(`${BASE_GECKO_API}/networks/base/pools/${poolAddr}/ohlcv/${pathSeg}?aggregate=${agg}&limit=120`);

      const list = ohlcvRes.data?.attributes?.ohlcv_list ?? [];
      if (list.length > 0) {
        marketRepo.upsertGeckoOhlcv(
          poolAddr,
          tfLabel,
          list.map(([ts, o, h, l, c, v]) => ({
            ts: Number(ts),
            open: Number(o),
            high: Number(h),
            low: Number(l),
            close: Number(c),
            volume: Number(v),
          }))
        );
      }
    }

    infraRepo.recordProviderHealth({
      providerName: "geckoterminal",
      status: "HEALTHY",
      latencyMs: Date.now() - start,
    });
    return true;
  } catch (err) {
    infraRepo.recordProviderHealth({
      providerName: "geckoterminal",
      status: "DEGRADED",
      latencyMs: Date.now() - start,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}
