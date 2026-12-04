import type { PublicClient } from "viem";
import type { DiscoveredProtocol } from "../../blockchain/discovery/index.js";
import { readVaultLiveSnapshot, type VaultLiveSnapshot } from "../../blockchain/readers/index.js";
import type { AppConfig } from "../../config/index.js";
import type { Repositories } from "../../database/repositories/index.js";
import { formatBigIntDecimal } from "../../utils/math.js";

export class VaultService {
  constructor(
    private readonly client: PublicClient,
    private readonly protocol: DiscoveredProtocol | null,
    private readonly cfg: AppConfig,
    private readonly repos: Repositories
  ) {}

  private async getLiveOrCachedSnapshot(): Promise<VaultLiveSnapshot | null> {
    if (this.protocol) {
      try {
        return await readVaultLiveSnapshot(this.client, this.protocol, this.cfg.AAVE_ENABLED);
      } catch {
        // Fallback to latest indexed snapshot if RPC transiently fails
      }
    }
    const row = this.repos.vault.getLatestVaultSnapshot(this.cfg.BASE_CHAIN_ID);
    if (!row) return null;
    return {
      blockNumber: Number(row.block_number),
      timestamp: Number(row.timestamp),
      totalAssetsUsdc: BigInt(String(row.total_assets_usdc)),
      vaultGrossWithoutLongDebtUsdc:
        BigInt(String(row.idle_usdc)) + BigInt(String(row.aave_supplied_usdc)),
      totalSupplyShares: BigInt(String(row.total_supply_shares)),
      lpPrice18: BigInt(String(row.lp_price_usdc_18)),
      idleUsdc: BigInt(String(row.idle_usdc)),
      aaveSuppliedUsdc: BigInt(String(row.aave_supplied_usdc)),
      outstandingLongDebtUsdc: BigInt(String(row.outstanding_long_debt_usdc)),
      longDebtIndexRay: BigInt(String(row.long_debt_index_ray)),
      totalLongDebtShares: BigInt(String(row.total_long_debt_shares)),
      totalQueuedShares: BigInt(String(row.total_queued_shares)),
      queuedWithdrawalAssetsUsdc: BigInt(String(row.queued_withdrawal_assets_usdc)),
      availableLiquidityForNewLongsUsdc: BigInt(String(row.available_liquidity_usdc)),
      totalUnclaimedUsdc: BigInt(String(row.total_unclaimed_usdc)),
      queueHead: 0n,
      queueTail: 0n,
      utilizationBps: Number(row.utilization_bps),
      longAprBps: Number(row.long_apr_bps),
      brokexAccruedRevenueUsdc: BigInt(String(row.brokex_accrued_revenue_usdc)),
    };
  }

  async getOverview() {
    const snap = await this.getLiveOrCachedSnapshot();
    const aaveDisabled = !this.cfg.AAVE_ENABLED || !this.protocol?.protocolState.globalAaveEnabled;

    if (!snap) {
      return {
        configured: Boolean(this.protocol),
        chainId: this.cfg.BASE_CHAIN_ID,
        totalNavUsdc: "0",
        totalNavFormatted: "0.000000",
        lpSupplyShares: "0",
        lpPrice18: "1000000000000000000",
        lpPriceFormatted: "1.000000",
        idleUsdc: "0",
        aaveSuppliedUsdc: "0",
        aaveStatus: aaveDisabled ? "DISABLED" : "ENABLED",
        outstandingLongDebtUsdc: "0",
        availableLiquidityUsdc: "0",
        fifoReservedUsdc: "0",
        utilizationBps: 0,
        longAprBps: this.protocol?.protocolState.longRateConfig.minAprBps ?? 0,
        brokexAccruedRevenueUsdc: "0",
      };
    }

    return {
      configured: Boolean(this.protocol),
      chainId: this.cfg.BASE_CHAIN_ID,
      blockNumber: snap.blockNumber,
      timestamp: snap.timestamp,
      // NAV sourced directly from BrokexVault.totalAssets()
      totalNavUsdc: snap.totalAssetsUsdc.toString(),
      totalNavFormatted: formatBigIntDecimal(snap.totalAssetsUsdc, 6, 6),
      lpSupplyShares: snap.totalSupplyShares.toString(),
      lpSupplyFormatted: formatBigIntDecimal(snap.totalSupplyShares, 9, 6),
      lpPrice18: snap.lpPrice18.toString(),
      lpPriceFormatted: formatBigIntDecimal(snap.lpPrice18, 18, 6),
      idleUsdc: snap.idleUsdc.toString(),
      aaveSuppliedUsdc: aaveDisabled ? "0" : snap.aaveSuppliedUsdc.toString(),
      aaveStatus: aaveDisabled ? "DISABLED" : "ENABLED",
      outstandingLongDebtUsdc: snap.outstandingLongDebtUsdc.toString(),
      availableLiquidityUsdc: snap.availableLiquidityForNewLongsUsdc.toString(),
      fifoReservedUsdc: snap.queuedWithdrawalAssetsUsdc.toString(),
      totalUnclaimedUsdc: snap.totalUnclaimedUsdc.toString(),
      utilizationBps: snap.utilizationBps,
      longAprBps: snap.longAprBps,
      longDebtIndexRay: snap.longDebtIndexRay.toString(),
      brokexAccruedRevenueUsdc: snap.brokexAccruedRevenueUsdc.toString(),
    };
  }

  async getBalanceSheet() {
    const overview = await this.getOverview();
    return {
      accountingModel: "O(1) provision-free ERC-4626 NAV = idleUsdc + aaveSuppliedUsdc + totalLongDebtUsdc",
      navSource: "BrokexVault.totalAssets()",
      assets: {
        idleUsdc: overview.idleUsdc,
        aaveSuppliedUsdc: overview.aaveSuppliedUsdc,
        aaveStatus: overview.aaveStatus,
        longReceivablesUsdc: overview.outstandingLongDebtUsdc,
        totalNavUsdc: overview.totalNavUsdc,
      },
      obligationsAndReserves: {
        fifoReservedUsdc: overview.fifoReservedUsdc,
        unclaimedFallbackUsdc: "totalUnclaimedUsdc" in overview ? overview.totalUnclaimedUsdc : "0",
        availableForNewLongsUsdc: overview.availableLiquidityUsdc,
      },
      isolatedProtocolRevenue: {
        brokexAccruedLongFeesUsdc: overview.brokexAccruedRevenueUsdc,
        excludedFromLpNav: true,
      },
    };
  }

  async getAssets() {
    return {
      registeredAssets: this.protocol?.assets ?? [],
      shortEnabled: this.cfg.SHORT_ENABLED,
      aaveEnabled: this.cfg.AAVE_ENABLED,
    };
  }

  async getLiquidity() {
    const snap = await this.getLiveOrCachedSnapshot();
    const aaveDisabled = !this.cfg.AAVE_ENABLED || !this.protocol?.protocolState.globalAaveEnabled;
    return {
      idleUsdc: snap?.idleUsdc.toString() ?? "0",
      aaveSuppliedUsdc: aaveDisabled ? "0" : snap?.aaveSuppliedUsdc.toString() ?? "0",
      aaveStatus: aaveDisabled ? "DISABLED" : "ENABLED",
      fifoReservedUsdc: snap?.queuedWithdrawalAssetsUsdc.toString() ?? "0",
      availableForNewLongsUsdc: snap?.availableLiquidityForNewLongsUsdc.toString() ?? "0",
      utilizationBps: snap?.utilizationBps ?? 0,
      longAprBps: snap?.longAprBps ?? 0,
    };
  }

  getHistory(range: string = "7D", interval: "1h" | "1d" = "1h") {
    const now = Math.floor(Date.now() / 1000);
    const secondsByRange: Record<string, number> = {
      "24H": 86400,
      "7D": 7 * 86400,
      "30D": 30 * 86400,
      "90D": 90 * 86400,
      ALL: now,
    };
    const span = secondsByRange[range.toUpperCase()] ?? 7 * 86400;
    const fromTs = Math.max(0, now - span);
    return {
      range: range.toUpperCase(),
      interval,
      metrics: this.repos.vault.getVaultHistory(this.cfg.BASE_CHAIN_ID, fromTs, interval),
      lpPriceHistory: this.repos.vault.getLpPriceHistory(this.cfg.BASE_CHAIN_ID, 200),
    };
  }

  async getPerformance() {
    const overview = await this.getOverview();
    const lpHistory = this.repos.vault.getLpPriceHistory(this.cfg.BASE_CHAIN_ID, 500) as Array<{
      lp_price_18: string;
      timestamp: number;
    }>;
    let returnSinceInceptionPct = 0;
    if (lpHistory.length >= 2) {
      const latest = Number(BigInt(lpHistory[0].lp_price_18)) / 1e18;
      const earliest = Number(BigInt(lpHistory[lpHistory.length - 1].lp_price_18)) / 1e18;
      if (earliest > 0) {
        returnSinceInceptionPct = ((latest - earliest) / earliest) * 100;
      }
    }
    return {
      lpPrice18: overview.lpPrice18,
      lpPriceFormatted: overview.lpPriceFormatted,
      currentLongAprBps: overview.longAprBps,
      utilizationBps: overview.utilizationBps,
      returnSinceInceptionPct,
      aaveYieldStatus: "DISABLED",
    };
  }

  getHolders(limit = 100) {
    return this.repos.vault.getLpHolders(this.cfg.BASE_CHAIN_ID, limit);
  }

  getOperations(limit = 50, offset = 0) {
    return this.repos.vault.getVaultOperations(this.cfg.BASE_CHAIN_ID, limit, offset);
  }

  getConfig() {
    return {
      contracts: this.protocol?.contracts ?? null,
      lpToken: this.protocol?.lpTokenMetadata ?? { name: "Brokex USDC Vault", symbol: "brkUSDC", decimals: 9 },
      usdc: this.protocol?.usdcMetadata ?? { name: "USD Coin", symbol: "USDC", decimals: 6 },
      protocolState: this.protocol?.protocolState ?? null,
      featureFlags: {
        longEnabled: this.cfg.LONG_ENABLED,
        shortEnabled: this.cfg.SHORT_ENABLED,
        aaveEnabled: this.cfg.AAVE_ENABLED,
      },
    };
  }
}
