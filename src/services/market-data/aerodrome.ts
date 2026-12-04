import type { PublicClient } from "viem";
import type { DiscoveredProtocol } from "../../blockchain/discovery/index.js";
import { readAerodromePoolState } from "../../blockchain/readers/index.js";
import type { TrackedAssetDefinition } from "../../config/index.js";
import type { MarketDataRepository } from "../../database/repositories/marketDataRepo.js";
import type { InfraRepository } from "../../database/repositories/infraRepo.js";

export async function syncAerodromeOnChainForAsset(
  client: PublicClient,
  chainId: number,
  asset: TrackedAssetDefinition,
  protocol: DiscoveredProtocol | null,
  marketRepo: MarketDataRepository,
  infraRepo: InfraRepository
) {
  const discovered = protocol?.assets.find(
    (a) => a.symbol.toLowerCase() === asset.symbol.toLowerCase()
  );
  const poolAddress = discovered?.pool ?? asset.poolAddress;
  if (!poolAddress) return null;

  const start = Date.now();
  try {
    const twapWindow = discovered?.twapWindowSeconds ?? 300;
    const snap = await readAerodromePoolState(client, {
      poolAddress,
      usdcIsToken0: discovered?.usdcIsToken0 ?? true,
      assetDecimals: discovered?.assetDecimals ?? asset.assetDecimals,
      twapWindowSeconds: twapWindow,
      chainlinkFeed: discovered?.chainlinkFeed ?? asset.chainlinkFeed,
      chainlinkDecimals: discovered?.feedDecimals ?? 8,
      registryAddress: discovered ? protocol?.contracts.registry ?? null : null,
      assetAddress: discovered?.address ?? null,
    });

    marketRepo.insertAerodromeSnapshot(chainId, asset.symbol, twapWindow, snap);
    infraRepo.recordProviderHealth({
      providerName: "aerodrome-onchain",
      status: "HEALTHY",
      latencyMs: Date.now() - start,
    });
    return snap;
  } catch (err) {
    infraRepo.recordProviderHealth({
      providerName: "aerodrome-onchain",
      status: "DEGRADED",
      latencyMs: Date.now() - start,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}
