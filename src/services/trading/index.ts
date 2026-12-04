import type { Address, PublicClient } from "viem";
import type { DiscoveredProtocol } from "../../blockchain/discovery/index.js";
import {
  readAssetInventory,
  readLongHealth,
  readLongPosition,
  readRiskPrice18,
} from "../../blockchain/readers/index.js";
import type { AppConfig } from "../../config/index.js";
import type { Repositories } from "../../database/repositories/index.js";

export class TradingService {
  constructor(
    private readonly client: PublicClient,
    private readonly protocol: DiscoveredProtocol | null,
    private readonly cfg: AppConfig,
    private readonly repos: Repositories
  ) {}

  async getOverview() {
    const chainId = this.cfg.BASE_CHAIN_ID;
    const openPositions = this.repos.trading.getPositions(chainId, { status: "OPEN", direction: "LONG" });
    const activeOrders = this.repos.trading.getOrders(chainId, { status: "ACTIVE" });
    const recentLiquidations = this.repos.trading.getLiquidations(chainId, 10, 0);

    const inventories: Array<Record<string, unknown>> = [];
    if (this.protocol) {
      for (const asset of this.protocol.assets) {
        try {
          const [inv, riskPrice18] = await Promise.all([
            readAssetInventory(this.client, this.protocol.contracts.longManager, asset),
            readRiskPrice18(this.client, this.protocol.contracts.registry, asset.address),
          ]);
          inventories.push({
            symbol: asset.symbol,
            assetAddress: asset.address,
            active: asset.active,
            longEnabled: asset.active && this.cfg.LONG_ENABLED,
            shortEnabled: false, // Disabled in V1
            riskPrice18: riskPrice18?.toString() ?? null,
            totalLongShares: inv.totalLongShares.toString(),
            totalBorrowedShares: inv.totalBorrowedShares.toString(),
            freePhysicalShares: inv.freePhysicalShares.toString(),
          });
        } catch {
          inventories.push({
            symbol: asset.symbol,
            assetAddress: asset.address,
            active: asset.active,
          });
        }
      }
    }

    return {
      chainId,
      longEnabled: this.cfg.LONG_ENABLED,
      shortEnabled: this.cfg.SHORT_ENABLED,
      openLongPositionsCount: openPositions.length,
      activeOrdersCount: activeOrders.length,
      recentLiquidationsCount: recentLiquidations.length,
      markets: inventories,
    };
  }

  async getPositions(filters: { status?: string; trader?: string; asset?: string; direction?: string } = {}) {
    if (filters.direction?.toUpperCase() === "SHORT" && !this.cfg.SHORT_ENABLED) {
      return {
        disabled: true,
        reason: "SHORT trading is disabled in V1 (SHORT_ENABLED=false)",
        positions: [] as Array<Record<string, unknown>>,
      };
    }

    const rows = this.repos.trading.getPositions(this.cfg.BASE_CHAIN_ID, {
      ...filters,
      direction: filters.direction ?? "LONG",
    });

    const enriched = await Promise.all(
      rows.map(async (row) => {
        if (!this.protocol || String(row.direction) !== "LONG" || String(row.status) !== "OPEN") {
          return row;
        }
        const trader = String(row.trader) as Address;
        const asset = String(row.asset) as Address;
        try {
          const [onChainPos, health] = await Promise.all([
            readLongPosition(this.client, this.protocol.contracts.longManager, trader, asset),
            readLongHealth(this.client, this.protocol.contracts.longManager, trader, asset),
          ]);
          return {
            ...row,
            on_chain: {
              shares: onChainPos.shares.toString(),
              debtShares: onChainPos.debtShares.toString(),
              reservedCloseShares: onChainPos.reservedCloseShares.toString(),
              positionEpoch: Number(onChainPos.positionEpoch),
            },
            health: {
              riskPrice18: health.price18.toString(),
              positionValueUsdc: health.positionValueUsdc.toString(),
              totalDebtUsdc: health.totalDebtUsdc.toString(),
              ltvBps: Number(health.ltvBps),
              maintenanceMarginBps: Number(health.maintenanceMarginBps),
              healthFactorWad: health.healthFactorWad.toString(),
              liquidationPrice18: health.liquidationPrice18.toString(),
              liquidatable: health.liquidatable,
            },
          };
        } catch {
          return row;
        }
      })
    );

    return {
      disabled: false,
      positions: enriched,
    };
  }

  async getPositionById(id: string) {
    // id format: "<trader>-<asset>" or "<trader>"
    const parts = id.split("-");
    const trader = parts[0];
    const asset = parts[1];
    const res = await this.getPositions({ trader, asset });
    return res.positions[0] ?? null;
  }

  getOrders(filters: { status?: string; trader?: string; asset?: string; direction?: string } = {}) {
    if (filters.direction?.toUpperCase() === "SHORT" && !this.cfg.SHORT_ENABLED) {
      return {
        disabled: true,
        reason: "SHORT orders are disabled in V1 (SHORT_ENABLED=false)",
        orders: [] as Array<Record<string, unknown>>,
      };
    }
    return {
      disabled: false,
      orders: this.repos.trading.getOrders(this.cfg.BASE_CHAIN_ID, filters),
    };
  }

  getOrderById(orderId: number) {
    return this.repos.trading.getOrderById(this.cfg.BASE_CHAIN_ID, orderId) ?? null;
  }

  getHistory(filters: { trader?: string; asset?: string; limit?: number; offset?: number } = {}) {
    return this.repos.trading.getTrades(this.cfg.BASE_CHAIN_ID, filters);
  }

  getLiquidations(limit = 50, offset = 0) {
    return this.repos.trading.getLiquidations(this.cfg.BASE_CHAIN_ID, limit, offset);
  }

  async getAssetTradingSummary(assetParam: string) {
    const meta = this.repos.marketData.getAssetBySymbol(assetParam);
    const assetAddr =
      (meta?.asset_address ? String(meta.asset_address) : null) ??
      (assetParam.startsWith("0x") ? assetParam : null);

    const discovered = this.protocol?.assets.find(
      (a) =>
        a.symbol.toLowerCase() === assetParam.toLowerCase() ||
        (assetAddr && a.address.toLowerCase() === assetAddr.toLowerCase())
    );

    if (!discovered) {
      return {
        symbol: meta?.symbol ?? assetParam,
        brokexAvailable: false,
        longEnabled: false,
        shortEnabled: false,
        reason: "Asset is not registered or enabled in Brokex V1 (initial deployment supports NVDAc LONG only)",
        positions: [] as Array<Record<string, unknown>>,
        orders: [] as Array<Record<string, unknown>>,
      };
    }

    const [positionsRes, ordersRes, inventory, riskPrice18] = await Promise.all([
      this.getPositions({ asset: discovered.address, status: "OPEN", direction: "LONG" }),
      Promise.resolve(this.getOrders({ asset: discovered.address, status: "ACTIVE" })),
      this.protocol
        ? readAssetInventory(this.client, this.protocol.contracts.longManager, discovered).catch((): null => null)
        : null,
      this.protocol
        ? readRiskPrice18(this.client, this.protocol.contracts.registry, discovered.address)
        : null,
    ]);

    return {
      symbol: discovered.symbol,
      assetAddress: discovered.address,
      brokexAvailable: discovered.active,
      longEnabled: discovered.active && this.cfg.LONG_ENABLED,
      shortEnabled: false,
      config: discovered,
      riskPrice18: riskPrice18?.toString() ?? null,
      inventory: inventory
        ? {
            totalLongShares: inventory.totalLongShares.toString(),
            totalBorrowedShares: inventory.totalBorrowedShares.toString(),
            freePhysicalShares: inventory.freePhysicalShares.toString(),
          }
        : null,
      positions: positionsRes.positions,
      orders: ordersRes.orders,
    };
  }
}
