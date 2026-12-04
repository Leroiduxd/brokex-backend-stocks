import type { Address, PublicClient } from "viem";
import type { DiscoveredProtocol } from "../../blockchain/discovery/index.js";
import type { Repositories } from "../../database/repositories/index.js";
import type { RealtimeEventBus } from "../../websocket/index.js";
import type { Logger } from "../../utils/logger.js";
import { stringifyWithBigInt } from "../../utils/math.js";
import { readLongPosition, readOrderOnChain } from "../../blockchain/readers/index.js";
import { buildContractAddressMap, decodeBrokexLog, type DecodedChainLog } from "../decoders/index.js";

export class EventProcessor {
  private readonly blockTsCache = new Map<number, number>();

  constructor(
    private readonly client: PublicClient,
    private readonly protocol: DiscoveredProtocol,
    private readonly repos: Repositories,
    private readonly bus: RealtimeEventBus,
    private readonly logger: Logger,
    private readonly shortEnabled: boolean
  ) {}

  private async getBlockTimestamp(blockNumber: number): Promise<number> {
    const cached = this.blockTsCache.get(blockNumber);
    if (cached !== undefined) return cached;
    const block = await this.client.getBlock({ blockNumber: BigInt(blockNumber) });
    const ts = Number(block.timestamp);
    this.repos.blockchain.upsertBlock({
      chainId: this.protocol.chainId,
      blockNumber,
      blockHash: block.hash,
      parentHash: block.parentHash,
      timestamp: ts,
    });
    this.blockTsCache.set(blockNumber, ts);
    if (this.blockTsCache.size > 500) {
      const firstKey = this.blockTsCache.keys().next().value;
      if (firstKey !== undefined) this.blockTsCache.delete(firstKey);
    }
    return ts;
  }

  async processDecodedLog(ev: DecodedChainLog, emitLiveUpdates: boolean): Promise<boolean> {
    const timestamp = await this.getBlockTimestamp(ev.blockNumber);
    const inserted = this.repos.blockchain.insertChainEvent({
      chainId: this.protocol.chainId,
      txHash: ev.txHash,
      logIndex: ev.logIndex,
      blockNumber: ev.blockNumber,
      blockHash: ev.blockHash,
      txIndex: ev.txIndex,
      blockTimestamp: timestamp,
      contractName: ev.contractName,
      contractAddress: ev.contractAddress,
      eventName: ev.eventName,
      topicsJson: JSON.stringify(ev.topics),
      dataHex: ev.data,
      decodedArgsJson: stringifyWithBigInt(ev.args),
    });

    if (!inserted) return false;

    const a = ev.args;
    const chainId = this.protocol.chainId;

    if (ev.contractName === "BrokexVault") {
      switch (ev.eventName) {
        case "Transfer": {
          this.repos.vault.applyLpTransfer({
            chainId,
            from: String(a.from),
            to: String(a.to),
            shares: BigInt(a.value as bigint | string | number),
            blockNumber: ev.blockNumber,
            timestamp,
            txHash: ev.txHash,
            logIndex: ev.logIndex,
          });
          break;
        }
        case "Deposit": {
          this.repos.vault.recordVaultOperation({
            chainId,
            txHash: ev.txHash,
            logIndex: ev.logIndex,
            blockNumber: ev.blockNumber,
            timestamp,
            operationType: "DEPOSIT",
            sender: String(a.sender),
            owner: String(a.owner),
            receiver: String(a.owner),
            assetsUsdc: BigInt(a.assets as bigint | string | number),
            shares: BigInt(a.shares as bigint | string | number),
          });
          if (emitLiveUpdates) {
            this.bus.broadcast("vault:update", { event: "Deposit", assets: String(a.assets), owner: a.owner });
            this.bus.broadcast("activity:new", { type: "VAULT_DEPOSIT", txHash: ev.txHash, owner: a.owner, assets: String(a.assets) });
          }
          break;
        }
        case "Withdraw": {
          this.repos.vault.recordVaultOperation({
            chainId,
            txHash: ev.txHash,
            logIndex: ev.logIndex,
            blockNumber: ev.blockNumber,
            timestamp,
            operationType: "WITHDRAW",
            sender: String(a.sender),
            owner: String(a.owner),
            receiver: String(a.receiver),
            assetsUsdc: BigInt(a.assets as bigint | string | number),
            shares: BigInt(a.shares as bigint | string | number),
          });
          if (emitLiveUpdates) {
            this.bus.broadcast("vault:update", { event: "Withdraw", assets: String(a.assets), owner: a.owner });
            this.bus.broadcast("activity:new", { type: "VAULT_WITHDRAW", txHash: ev.txHash, owner: a.owner, assets: String(a.assets) });
          }
          break;
        }
        case "WithdrawalRequested": {
          this.repos.fifo.recordWithdrawalRequested({
            chainId,
            requestId: Number(a.requestId),
            owner: String(a.owner),
            shares: BigInt(a.shares as bigint | string | number),
            blockNumber: ev.blockNumber,
            timestamp,
            txHash: ev.txHash,
            logIndex: ev.logIndex,
          });
          if (emitLiveUpdates) {
            this.bus.broadcast("fifo:update", { event: "WithdrawalRequested", requestId: Number(a.requestId), owner: a.owner });
            this.bus.broadcast("activity:new", { type: "FIFO_REQUESTED", requestId: Number(a.requestId), txHash: ev.txHash });
          }
          break;
        }
        case "WithdrawalProcessed": {
          this.repos.fifo.recordWithdrawalProcessed({
            chainId,
            requestId: Number(a.requestId),
            owner: String(a.owner),
            sharesBurned: BigInt(a.sharesBurned as bigint | string | number),
            assetsPaid: BigInt(a.assetsPaid as bigint | string | number),
            completed: Boolean(a.completed),
            blockNumber: ev.blockNumber,
            timestamp,
            txHash: ev.txHash,
            logIndex: ev.logIndex,
          });
          if (emitLiveUpdates) {
            this.bus.broadcast("fifo:update", {
              event: "WithdrawalProcessed",
              requestId: Number(a.requestId),
              assetsPaid: String(a.assetsPaid),
              completed: Boolean(a.completed),
            });
            this.bus.broadcast("vault:update", { event: "WithdrawalProcessed" });
          }
          break;
        }
        case "LongDebtLent": {
          this.repos.vault.recordVaultOperation({
            chainId,
            txHash: ev.txHash,
            logIndex: ev.logIndex,
            blockNumber: ev.blockNumber,
            timestamp,
            operationType: "BORROW_LONG",
            assetsUsdc: BigInt(a.amount as bigint | string | number),
            shares: 0n,
          });
          break;
        }
        case "ShortBackstopCovered": {
          this.repos.vault.recordVaultOperation({
            chainId,
            txHash: ev.txHash,
            logIndex: ev.logIndex,
            blockNumber: ev.blockNumber,
            timestamp,
            operationType: "SHORT_BACKSTOP",
            assetsUsdc: BigInt(a.deficitUsdc as bigint | string | number),
            shares: 0n,
          });
          break;
        }
      }
    } else if (ev.contractName === "LongManager") {
      switch (ev.eventName) {
        case "LongOpened":
        case "LongIncreased": {
          const trader = String(a.trader) as Address;
          const asset = String(a.asset) as Address;
          const onChain = await readLongPosition(
            this.client,
            this.protocol.contracts.longManager,
            trader,
            asset
          ).catch((): null => null);

          this.repos.trading.recordLongOpenedOrIncreased({
            chainId,
            trader,
            asset,
            marginUsdc: BigInt(a.marginUsdc as bigint | string | number),
            leverageBps: Number(a.leverageBps),
            borrowedUsdc: BigInt(a.borrowedUsdc as bigint | string | number),
            sharesReceived: BigInt(a.sharesReceived as bigint | string | number),
            openFeeUsdc: BigInt(a.openFeeUsdc as bigint | string | number),
            execPrice18: BigInt(a.execPrice18 as bigint | string | number),
            isIncrease: ev.eventName === "LongIncreased",
            blockNumber: ev.blockNumber,
            timestamp,
            txHash: ev.txHash,
            logIndex: ev.logIndex,
            onChainShares: onChain?.shares,
            onChainDebtShares: onChain?.debtShares,
            onChainReserved: onChain?.reservedCloseShares,
            onChainEpoch: onChain ? Number(onChain.positionEpoch) : undefined,
          });
          if (emitLiveUpdates) {
            this.bus.broadcast("position:update", { trader, asset, direction: "LONG", event: ev.eventName });
            this.bus.broadcast("vault:update", { event: ev.eventName });
            this.bus.broadcast("activity:new", { type: ev.eventName, trader, asset, txHash: ev.txHash });
          }
          break;
        }
        case "LongClosed": {
          const trader = String(a.trader) as Address;
          const asset = String(a.asset) as Address;
          const onChain = await readLongPosition(
            this.client,
            this.protocol.contracts.longManager,
            trader,
            asset
          ).catch((): null => null);

          this.repos.trading.recordLongClosed({
            chainId,
            trader,
            asset,
            sharesClosed: BigInt(a.sharesClosed as bigint | string | number),
            usdcProceeds: BigInt(a.usdcProceeds as bigint | string | number),
            debtRepaid: BigInt(a.debtRepaid as bigint | string | number),
            badDebt: BigInt(a.badDebt as bigint | string | number),
            closeFeeUsdc: BigInt(a.closeFeeUsdc as bigint | string | number),
            traderPayout: BigInt(a.traderPayout as bigint | string | number),
            execPrice18: BigInt(a.execPrice18 as bigint | string | number),
            blockNumber: ev.blockNumber,
            timestamp,
            txHash: ev.txHash,
            logIndex: ev.logIndex,
            onChainShares: onChain?.shares,
            onChainDebtShares: onChain?.debtShares,
            onChainReserved: onChain?.reservedCloseShares,
            onChainEpoch: onChain ? Number(onChain.positionEpoch) : undefined,
          });
          if (emitLiveUpdates) {
            this.bus.broadcast("position:update", { trader, asset, direction: "LONG", event: "LongClosed" });
            this.bus.broadcast("vault:update", { event: "LongClosed" });
            this.bus.broadcast("activity:new", { type: "LongClosed", trader, asset, txHash: ev.txHash });
          }
          break;
        }
        case "MarginAdded": {
          const trader = String(a.trader) as Address;
          const asset = String(a.asset) as Address;
          const onChain = await readLongPosition(
            this.client,
            this.protocol.contracts.longManager,
            trader,
            asset
          ).catch((): null => null);
          this.repos.trading.recordMarginAdded({
            chainId,
            trader,
            asset,
            isLong: Boolean(a.isLong),
            amountUsdc: BigInt(a.amountUsdc as bigint | string | number),
            blockNumber: ev.blockNumber,
            timestamp,
            txHash: ev.txHash,
            logIndex: ev.logIndex,
            onChainDebtShares: onChain?.debtShares,
          });
          if (emitLiveUpdates) {
            this.bus.broadcast("position:update", { trader, asset, direction: "LONG", event: "MarginAdded" });
          }
          break;
        }
        case "Liquidated": {
          this.repos.trading.recordLiquidated({
            chainId,
            trader: String(a.trader),
            asset: String(a.asset),
            isLong: Boolean(a.isLong),
            liquidator: String(a.liquidator),
            sharesClosed: BigInt(a.sharesClosed as bigint | string | number),
            execPrice18: BigInt(a.execPrice18 as bigint | string | number),
            badDebt: BigInt(a.badDebt as bigint | string | number),
            blockNumber: ev.blockNumber,
            timestamp,
            txHash: ev.txHash,
            logIndex: ev.logIndex,
          });
          if (emitLiveUpdates) {
            this.bus.broadcast("liquidation:new", {
              trader: a.trader,
              asset: a.asset,
              direction: "LONG",
              sharesClosed: String(a.sharesClosed),
              execPrice18: String(a.execPrice18),
              txHash: ev.txHash,
            });
            this.bus.broadcast("activity:new", { type: "LIQUIDATION", trader: a.trader, txHash: ev.txHash });
          }
          break;
        }
      }
    } else if (ev.contractName === "BrokexRouter") {
      switch (ev.eventName) {
        case "LimitOrderCreated": {
          const orderId = Number(a.orderId);
          const onChainOrd = await readOrderOnChain(
            this.client,
            this.protocol.contracts.router,
            BigInt(orderId)
          ).catch((): null => null);
          this.repos.trading.recordOrderCreated({
            chainId,
            orderId,
            trader: String(a.trader),
            asset: String(a.asset),
            orderType: Number(a.orderType),
            amount: BigInt(a.amount as bigint | string | number),
            leverageBps: Number(a.leverageBps),
            maxSlippageBps: onChainOrd ? onChainOrd.maxSlippageBps : 0,
            triggerPrice18: BigInt(a.triggerPrice18 as bigint | string | number),
            expiry: Number(a.expiry),
            positionEpoch: onChainOrd ? Number(onChainOrd.positionEpoch) : 0,
            blockNumber: ev.blockNumber,
            timestamp,
            txHash: ev.txHash,
          });
          if (emitLiveUpdates) {
            this.bus.broadcast("order:new", { orderId, trader: a.trader, asset: a.asset, orderType: Number(a.orderType) });
            this.bus.broadcast("activity:new", { type: "ORDER_CREATED", orderId, txHash: ev.txHash });
          }
          break;
        }
        case "LimitOrderExecuted": {
          this.repos.trading.recordOrderExecuted({
            chainId,
            orderId: Number(a.orderId),
            trader: String(a.trader),
            asset: String(a.asset),
            orderType: Number(a.orderType),
            executionKind: "LIMIT_EXECUTED",
            execPrice18: BigInt(a.execPrice18 as bigint | string | number),
            blockNumber: ev.blockNumber,
            timestamp,
            txHash: ev.txHash,
            logIndex: ev.logIndex,
          });
          if (emitLiveUpdates) {
            this.bus.broadcast("order:executed", { orderId: Number(a.orderId), execPrice18: String(a.execPrice18), txHash: ev.txHash });
          }
          break;
        }
        case "StopLossTriggered":
        case "TakeProfitTriggered": {
          const orderId = Number(a.orderId);
          const existing = this.repos.trading.getOrderById(chainId, orderId);
          const oType = existing ? Number(existing.order_type) : ev.eventName === "StopLossTriggered" ? 4 : 5;
          this.repos.trading.recordOrderExecuted({
            chainId,
            orderId,
            trader: String(a.trader),
            asset: String(a.asset),
            orderType: oType,
            executionKind: ev.eventName === "StopLossTriggered" ? "SL_TRIGGERED" : "TP_TRIGGERED",
            triggerRiskPrice18: BigInt(a.triggerRiskPrice18 as bigint | string | number),
            execPrice18: BigInt(a.execPrice18 as bigint | string | number),
            blockNumber: ev.blockNumber,
            timestamp,
            txHash: ev.txHash,
            logIndex: ev.logIndex,
          });
          if (emitLiveUpdates) {
            this.bus.broadcast("order:executed", { orderId, kind: ev.eventName, execPrice18: String(a.execPrice18), txHash: ev.txHash });
          }
          break;
        }
        case "CloseOrderExecuted": {
          this.repos.trading.recordOrderExecuted({
            chainId,
            orderId: Number(a.orderId),
            trader: String(a.trader),
            asset: String(a.asset),
            orderType: Number(a.orderType),
            executionKind: "CLOSE_EXECUTED",
            requestedShares: BigInt(a.requestedShares as bigint | string | number),
            closedShares: BigInt(a.closedShares as bigint | string | number),
            execPrice18: BigInt(a.execPrice18 as bigint | string | number),
            blockNumber: ev.blockNumber,
            timestamp,
            txHash: ev.txHash,
            logIndex: ev.logIndex,
          });
          break;
        }
        case "CloseOrderCleaned": {
          this.repos.trading.recordOrderExecuted({
            chainId,
            orderId: Number(a.orderId),
            trader: String(a.trader),
            asset: String(a.asset),
            orderType: Number(a.orderType),
            executionKind: "CLEANED",
            requestedShares: BigInt(a.requestedShares as bigint | string | number),
            execPrice18: 0n,
            blockNumber: ev.blockNumber,
            timestamp,
            txHash: ev.txHash,
            logIndex: ev.logIndex,
          });
          break;
        }
        case "LimitOrderCancelled": {
          this.repos.trading.recordOrderCancelled({
            chainId,
            orderId: Number(a.orderId),
            timestamp,
            txHash: ev.txHash,
          });
          if (emitLiveUpdates) {
            this.bus.broadcast("order:cancelled", { orderId: Number(a.orderId), txHash: ev.txHash });
          }
          break;
        }
      }
    } else if (ev.contractName === "ShortManager") {
      if (!this.shortEnabled) {
        this.logger.warn(
          { eventName: ev.eventName, txHash: ev.txHash },
          "Observed ShortManager event while SHORT_ENABLED=false; logged for audit only, no execution action taken"
        );
      }
    }

    return true;
  }

  async fetchAndProcessRange(
    fromBlock: number,
    toBlock: number,
    emitLiveUpdates: boolean
  ): Promise<number> {
    if (toBlock < fromBlock) return 0;
    const contractMap = buildContractAddressMap(this.protocol);
    const addresses = Array.from(contractMap.keys()) as Address[];

    const logs = await this.client.getLogs({
      address: addresses,
      fromBlock: BigInt(fromBlock),
      toBlock: BigInt(toBlock),
    });

    let count = 0;
    for (const log of logs) {
      const decoded = decodeBrokexLog(log, contractMap);
      if (!decoded) continue;
      const added = await this.processDecodedLog(decoded, emitLiveUpdates);
      if (added) count++;
    }
    return count;
  }
}
