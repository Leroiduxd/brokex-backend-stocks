import type { Address, PublicClient } from "viem";
import type { AppConfig } from "../../config/index.js";
import type { DiscoveredProtocol } from "../../blockchain/discovery/index.js";
import {
  readLongPosition,
  readOrderOnChain,
  readVaultLiveSnapshot,
  readWithdrawalRequestOnChain,
} from "../../blockchain/readers/index.js";
import type { Repositories } from "../../database/repositories/index.js";
import type { RealtimeEventBus } from "../../websocket/index.js";
import type { Logger } from "../../utils/logger.js";

export async function reconcileProtocolState(params: {
  client: PublicClient;
  protocol: DiscoveredProtocol;
  cfg: AppConfig;
  repos: Repositories;
  bus: RealtimeEventBus;
  logger: Logger;
}) {
  const { client, protocol, cfg, repos, bus, logger } = params;
  const chainId = protocol.chainId;

  const vaultSnap = await readVaultLiveSnapshot(client, protocol, cfg.AAVE_ENABLED);
  repos.vault.insertVaultSnapshot(chainId, vaultSnap, cfg.AAVE_ENABLED);

  // Reconcile open LONG positions
  const openLongs = repos.trading.getPositions(chainId, { status: "OPEN", direction: "LONG" });
  for (const pos of openLongs) {
    const trader = String(pos.trader) as Address;
    const asset = String(pos.asset) as Address;
    try {
      const onChain = await readLongPosition(client, protocol.contracts.longManager, trader, asset);
      repos.trading.reconcilePositionFromChain({
        chainId,
        trader,
        asset,
        direction: "LONG",
        shares: onChain.shares,
        debtShares: onChain.debtShares,
        reservedCloseShares: onChain.reservedCloseShares,
        positionEpoch: Number(onChain.positionEpoch),
      });
    } catch (err) {
      logger.warn({ trader, asset, err }, "Failed to reconcile LONG position");
    }
  }

  // Reconcile active orders
  const activeOrders = repos.trading.getOrders(chainId, { status: "ACTIVE" });
  for (const ord of activeOrders) {
    try {
      const onChainOrd = await readOrderOnChain(
        client,
        protocol.contracts.router,
        BigInt(Number(ord.order_id))
      );
      if (!onChainOrd.active) {
        repos.trading.reconcileOrderStatus(chainId, Number(ord.order_id), false);
      }
    } catch (err) {
      logger.warn({ orderId: ord.order_id, err }, "Failed to reconcile order");
    }
  }

  // Reconcile FIFO queue from queueHead to queueTail
  for (let reqId = vaultSnap.queueHead; reqId < vaultSnap.queueTail; reqId++) {
    try {
      const req = await readWithdrawalRequestOnChain(client, protocol.contracts.vault, reqId);
      repos.fifo.reconcileRequestFromChain({
        chainId,
        requestId: Number(reqId),
        owner: req.owner,
        sharesRemaining: req.sharesRemaining,
        requestedAt: req.requestedAt,
      });
    } catch (err) {
      logger.warn({ reqId: reqId.toString(), err }, "Failed to reconcile FIFO request");
    }
  }

  bus.broadcast("vault:update", {
    totalAssetsUsdc: vaultSnap.totalAssetsUsdc.toString(),
    lpPrice18: vaultSnap.lpPrice18.toString(),
    availableLiquidityUsdc: vaultSnap.availableLiquidityForNewLongsUsdc.toString(),
    utilizationBps: vaultSnap.utilizationBps,
    longAprBps: vaultSnap.longAprBps,
  });

  return vaultSnap;
}
