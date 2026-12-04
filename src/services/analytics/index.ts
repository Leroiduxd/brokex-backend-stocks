import type { AppConfig } from "../../config/index.js";
import type { Repositories } from "../../database/repositories/index.js";

export class AnalyticsService {
  constructor(
    private readonly cfg: AppConfig,
    private readonly repos: Repositories
  ) {}

  getActivity(limit = 50, offset = 0) {
    const chainId = this.cfg.BASE_CHAIN_ID;
    const events = this.repos.blockchain.getRecentEvents(limit, offset) as Array<
      Record<string, unknown>
    >;
    const vaultOps = this.repos.vault.getVaultOperations(chainId, limit, offset);
    const trades = this.repos.trading.getTrades(chainId, { limit, offset });
    const liquidations = this.repos.trading.getLiquidations(chainId, limit, offset);

    return {
      chainId,
      recentEvents: events,
      vaultOperations: vaultOps,
      trades,
      liquidations,
    };
  }
}
