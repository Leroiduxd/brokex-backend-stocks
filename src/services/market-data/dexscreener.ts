import type { MarketDataRepository } from "../../database/repositories/marketDataRepo.js";
import type { InfraRepository } from "../../database/repositories/infraRepo.js";
import type { TrackedAssetDefinition } from "../../config/index.js";

const DEXSCREENER_BASE = "https://api.dexscreener.com/latest/dex";

interface DexPairPayload {
  chainId?: string;
  dexId?: string;
  pairAddress?: string;
  priceUsd?: string;
  priceNative?: string;
  liquidity?: { usd?: number };
  fdv?: number;
  marketCap?: number;
  volume?: { m5?: number; h1?: number; h6?: number; h24?: number };
  txns?: {
    m5?: { buys?: number; sells?: number };
    h1?: { buys?: number; sells?: number };
    h6?: { buys?: number; sells?: number };
    h24?: { buys?: number; sells?: number };
  };
  priceChange?: { m5?: number; h1?: number; h6?: number; h24?: number };
}

export async function syncDexScreenerForAsset(
  asset: TrackedAssetDefinition,
  marketRepo: MarketDataRepository,
  infraRepo: InfraRepository
): Promise<boolean> {
  if (!asset.assetAddress && !asset.poolAddress) return false;
  const start = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);

  try {
    const url = asset.poolAddress
      ? `${DEXSCREENER_BASE}/pairs/base/${asset.poolAddress}`
      : `${DEXSCREENER_BASE}/tokens/${asset.assetAddress}`;

    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`DexScreener HTTP ${res.status}`);
    const data = (await res.json()) as { pairs?: DexPairPayload[]; pair?: DexPairPayload };
    const pairs = data.pairs ?? (data.pair ? [data.pair] : []);
    const basePairs = pairs.filter((p) => p.chainId === "base");
    const target =
      basePairs.find(
        (p) => asset.poolAddress && p.pairAddress?.toLowerCase() === asset.poolAddress.toLowerCase()
      ) ??
      basePairs.find((p) => p.dexId?.includes("aerodrome")) ??
      basePairs[0];

    if (!target || !target.pairAddress) {
      return false;
    }

    marketRepo.upsertDexScreenerPair({
      pairAddress: target.pairAddress,
      symbol: asset.symbol,
      dexId: target.dexId ?? "aerodrome",
      priceUsd: target.priceUsd ? Number(target.priceUsd) : null,
      priceNative: target.priceNative ? Number(target.priceNative) : null,
      liquidityUsd: target.liquidity?.usd ?? null,
      fdv: target.fdv ?? null,
      marketCap: target.marketCap ?? null,
      volumeM5: target.volume?.m5 ?? null,
      volumeH1: target.volume?.h1 ?? null,
      volumeH6: target.volume?.h6 ?? null,
      volumeH24: target.volume?.h24 ?? null,
      buysM5: target.txns?.m5?.buys ?? null,
      sellsM5: target.txns?.m5?.sells ?? null,
      buysH1: target.txns?.h1?.buys ?? null,
      sellsH1: target.txns?.h1?.sells ?? null,
      buysH6: target.txns?.h6?.buys ?? null,
      sellsH6: target.txns?.h6?.sells ?? null,
      buysH24: target.txns?.h24?.buys ?? null,
      sellsH24: target.txns?.h24?.sells ?? null,
      priceChangeM5: target.priceChange?.m5 ?? null,
      priceChangeH1: target.priceChange?.h1 ?? null,
      priceChangeH6: target.priceChange?.h6 ?? null,
      priceChangeH24: target.priceChange?.h24 ?? null,
      rawJson: JSON.stringify(target),
    });

    infraRepo.recordProviderHealth({
      providerName: "dexscreener",
      status: "HEALTHY",
      latencyMs: Date.now() - start,
    });
    return true;
  } catch (err) {
    infraRepo.recordProviderHealth({
      providerName: "dexscreener",
      status: "DEGRADED",
      latencyMs: Date.now() - start,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    return false;
  } finally {
    clearTimeout(timeout);
  }
}
