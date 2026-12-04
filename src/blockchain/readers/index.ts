import { zeroAddress, type Address, type PublicClient } from "viem";
import { ABIS } from "../abis/index.js";
import { readAbiContract } from "../contracts/index.js";
import type { DiscoveredAsset, DiscoveredProtocol } from "../discovery/index.js";
import { BPS, mulDivFloor, sqrtPriceX96ToPrice18 } from "../../utils/math.js";

export interface VaultLiveSnapshot {
  blockNumber: number;
  timestamp: number;
  totalAssetsUsdc: bigint; // BrokexVault.totalAssets() — authoritative NAV
  vaultGrossWithoutLongDebtUsdc: bigint;
  totalSupplyShares: bigint;
  lpPrice18: bigint; // 1e18 USD per 1.0 brkUSDC
  idleUsdc: bigint;
  aaveSuppliedUsdc: bigint;
  outstandingLongDebtUsdc: bigint;
  longDebtIndexRay: bigint;
  totalLongDebtShares: bigint;
  totalQueuedShares: bigint;
  queuedWithdrawalAssetsUsdc: bigint;
  availableLiquidityForNewLongsUsdc: bigint;
  totalUnclaimedUsdc: bigint;
  queueHead: bigint;
  queueTail: bigint;
  utilizationBps: number;
  longAprBps: number;
  brokexAccruedRevenueUsdc: bigint;
}

export interface OnChainLongPosition {
  shares: bigint;
  debtShares: bigint;
  reservedCloseShares: bigint;
  positionEpoch: bigint;
}

export interface OnChainLongHealth {
  price18: bigint;
  positionValueUsdc: bigint;
  totalDebtUsdc: bigint;
  ltvBps: bigint;
  maintenanceMarginBps: bigint;
  healthFactorWad: bigint;
  liquidationPrice18: bigint;
  liquidatable: boolean;
}

export interface OnChainOrder {
  trader: Address;
  asset: Address;
  orderType: number;
  leverageBps: number;
  maxSlippageBps: number;
  expiry: bigint;
  positionEpoch: bigint;
  amount: bigint;
  triggerPrice18: bigint;
  active: boolean;
}

export interface AerodromePoolState {
  poolAddress: Address;
  blockNumber: number;
  timestamp: number;
  sqrtPriceX96: bigint;
  tick: number;
  liquidity: bigint;
  observationCardinality: number;
  unlocked: boolean;
  spotPrice18: bigint;
  twapPrice18: bigint | null;
  twapAvailable: boolean;
  chainlinkPrice18: bigint | null;
  chainlinkUpdatedAt: number | null;
  riskPrice18: bigint | null;
}

export async function readVaultLiveSnapshot(
  client: PublicClient,
  protocol: DiscoveredProtocol,
  aaveEnabled: boolean
): Promise<VaultLiveSnapshot> {
  const { vault, longManager, usdc } = protocol.contracts;
  const block = await client.getBlock();
  const blockNumber = Number(block.number);
  const timestamp = Number(block.timestamp);

  const [
    totalAssetsUsdc,
    vaultGrossWithoutLongDebtUsdc,
    totalSupplyShares,
    totalQueuedShares,
    queuedWithdrawalAssetsUsdc,
    availableLiquidityForNewLongsUsdc,
    totalUnclaimedUsdc,
    queueHead,
    queueTail,
    usdcBalanceOfVault,
    longDebtIndexRay,
    totalLongDebtShares,
    outstandingLongDebtUsdc,
    longAprBps,
    brokexAccruedRevenueUsdc,
    lpAssetsForOneShare,
  ] = await Promise.all([
    readAbiContract(client, { address: vault, abi: ABIS.BrokexVault, functionName: "totalAssets" }) as Promise<bigint>,
    readAbiContract(client, {
      address: vault,
      abi: ABIS.BrokexVault,
      functionName: "vaultGrossAssetsWithoutLongDebt",
    }) as Promise<bigint>,
    readAbiContract(client, { address: vault, abi: ABIS.BrokexVault, functionName: "totalSupply" }) as Promise<bigint>,
    readAbiContract(client, { address: vault, abi: ABIS.BrokexVault, functionName: "totalQueuedShares" }) as Promise<bigint>,
    readAbiContract(client, {
      address: vault,
      abi: ABIS.BrokexVault,
      functionName: "queuedWithdrawalAssets",
    }) as Promise<bigint>,
    readAbiContract(client, {
      address: vault,
      abi: ABIS.BrokexVault,
      functionName: "availableLiquidityForNewLongs",
    }) as Promise<bigint>,
    readAbiContract(client, {
      address: vault,
      abi: ABIS.BrokexVault,
      functionName: "totalUnclaimedUsdc",
    }) as Promise<bigint>,
    readAbiContract(client, { address: vault, abi: ABIS.BrokexVault, functionName: "queueHead" }) as Promise<bigint>,
    readAbiContract(client, { address: vault, abi: ABIS.BrokexVault, functionName: "queueTail" }) as Promise<bigint>,
    readAbiContract(client, {
      address: usdc,
      abi: ABIS.IERC20Metadata,
      functionName: "balanceOf",
      args: [vault],
    }) as Promise<bigint>,
    readAbiContract(client, {
      address: longManager,
      abi: ABIS.LongManager,
      functionName: "previewLongDebtIndex",
    }) as Promise<bigint>,
    readAbiContract(client, {
      address: longManager,
      abi: ABIS.LongManager,
      functionName: "totalLongDebtShares",
    }) as Promise<bigint>,
    readAbiContract(client, {
      address: longManager,
      abi: ABIS.LongManager,
      functionName: "totalLongDebtUsdc",
    }) as Promise<bigint>,
    readAbiContract(client, {
      address: longManager,
      abi: ABIS.LongManager,
      functionName: "currentLongAprBps",
    }) as Promise<bigint>,
    readAbiContract(client, {
      address: longManager,
      abi: ABIS.LongManager,
      functionName: "brokexAccruedRevenue",
    }) as Promise<bigint>,
    readAbiContract(client, {
      address: vault,
      abi: ABIS.BrokexVault,
      functionName: "convertToAssets",
      args: [10n ** 9n], // 1.0 brkUSDC (9 decimals)
    }) as Promise<bigint>,
  ]);

  let aaveSuppliedUsdc = 0n;
  if (aaveEnabled && protocol.protocolState.globalAaveEnabled) {
    aaveSuppliedUsdc = (await readAbiContract(client, {
      address: vault,
      abi: ABIS.BrokexVault,
      functionName: "aaveSuppliedAssets",
    })) as bigint;
  }

  const idleUsdc = usdcBalanceOfVault > totalUnclaimedUsdc ? usdcBalanceOfVault - totalUnclaimedUsdc : 0n;
  const grossForUtil = vaultGrossWithoutLongDebtUsdc + outstandingLongDebtUsdc;
  const utilizationBps =
    grossForUtil === 0n
      ? 0
      : Number(
          outstandingLongDebtUsdc >= grossForUtil
            ? BPS
            : mulDivFloor(outstandingLongDebtUsdc, BPS, grossForUtil)
        );

  // convertToAssets(1e9) returns 6-decimal USDC; scale by 1e12 to get 18-decimal price
  const lpPrice18 = lpAssetsForOneShare * 10n ** 12n;

  return {
    blockNumber,
    timestamp,
    totalAssetsUsdc,
    vaultGrossWithoutLongDebtUsdc,
    totalSupplyShares,
    lpPrice18,
    idleUsdc,
    aaveSuppliedUsdc,
    outstandingLongDebtUsdc,
    longDebtIndexRay,
    totalLongDebtShares,
    totalQueuedShares,
    queuedWithdrawalAssetsUsdc,
    availableLiquidityForNewLongsUsdc,
    totalUnclaimedUsdc,
    queueHead,
    queueTail,
    utilizationBps,
    longAprBps: Number(longAprBps),
    brokexAccruedRevenueUsdc,
  };
}

export async function readLongPosition(
  client: PublicClient,
  longManager: Address,
  trader: Address,
  asset: Address
): Promise<OnChainLongPosition> {
  const pos = (await readAbiContract(client, {
    address: longManager,
    abi: ABIS.LongManager,
    functionName: "getPosition",
    args: [trader, asset],
  })) as {
    shares: bigint;
    debtShares: bigint;
    reservedCloseShares: bigint;
    positionEpoch: bigint;
  };
  return {
    shares: BigInt(pos.shares),
    debtShares: BigInt(pos.debtShares),
    reservedCloseShares: BigInt(pos.reservedCloseShares),
    positionEpoch: BigInt(pos.positionEpoch),
  };
}

export async function readLongHealth(
  client: PublicClient,
  longManager: Address,
  trader: Address,
  asset: Address
): Promise<OnChainLongHealth> {
  const h = (await readAbiContract(client, {
    address: longManager,
    abi: ABIS.LongManager,
    functionName: "getLongHealth",
    args: [trader, asset],
  })) as OnChainLongHealth;
  return {
    price18: BigInt(h.price18),
    positionValueUsdc: BigInt(h.positionValueUsdc),
    totalDebtUsdc: BigInt(h.totalDebtUsdc),
    ltvBps: BigInt(h.ltvBps),
    maintenanceMarginBps: BigInt(h.maintenanceMarginBps),
    healthFactorWad: BigInt(h.healthFactorWad),
    liquidationPrice18: BigInt(h.liquidationPrice18),
    liquidatable: Boolean(h.liquidatable),
  };
}

export async function readOrderOnChain(
  client: PublicClient,
  router: Address,
  orderId: bigint
): Promise<OnChainOrder> {
  const res = (await readAbiContract(client, {
    address: router,
    abi: ABIS.BrokexRouter,
    functionName: "orders",
    args: [orderId],
  })) as readonly [
    Address,
    Address,
    number,
    number,
    number,
    number | bigint,
    bigint,
    bigint,
    bigint,
    boolean
  ];

  return {
    trader: res[0],
    asset: res[1],
    orderType: Number(res[2]),
    leverageBps: Number(res[3]),
    maxSlippageBps: Number(res[4]),
    expiry: BigInt(res[5]),
    positionEpoch: BigInt(res[6]),
    amount: BigInt(res[7]),
    triggerPrice18: BigInt(res[8]),
    active: Boolean(res[9]),
  };
}

export async function readWithdrawalRequestOnChain(
  client: PublicClient,
  vault: Address,
  requestId: bigint
): Promise<{ owner: Address; sharesRemaining: bigint; requestedAt: number }> {
  const res = (await readAbiContract(client, {
    address: vault,
    abi: ABIS.BrokexVault,
    functionName: "withdrawalQueue",
    args: [requestId],
  })) as readonly [Address, bigint, number | bigint];

  return {
    owner: res[0],
    sharesRemaining: BigInt(res[1]),
    requestedAt: Number(res[2]),
  };
}

export async function readRiskPrice18(
  client: PublicClient,
  registry: Address,
  asset: Address
): Promise<bigint | null> {
  try {
    const p = (await readAbiContract(client, {
      address: registry,
      abi: ABIS.BrokexRegistry,
      functionName: "getRiskPrice18",
      args: [asset],
    })) as bigint;
    return BigInt(p);
  } catch {
    return null;
  }
}

export async function readAerodromePoolState(
  client: PublicClient,
  params: {
    poolAddress: Address;
    usdcIsToken0: boolean;
    assetDecimals: number;
    twapWindowSeconds: number;
    chainlinkFeed?: Address | null;
    chainlinkDecimals?: number;
    registryAddress?: Address | null;
    assetAddress?: Address | null;
  }
): Promise<AerodromePoolState> {
  const block = await client.getBlock();
  const blockNumber = Number(block.number);
  const timestamp = Number(block.timestamp);

  const [slot0, liquidity] = await Promise.all([
    readAbiContract(client, {
      address: params.poolAddress,
      abi: ABIS.AerodromeCLPool,
      functionName: "slot0",
    }) as Promise<readonly [bigint, number, number, number, number, boolean]>,
    readAbiContract(client, {
      address: params.poolAddress,
      abi: ABIS.AerodromeCLPool,
      functionName: "liquidity",
    }) as Promise<bigint>,
  ]);

  const sqrtPriceX96 = BigInt(slot0[0]);
  const tick = Number(slot0[1]);
  const observationCardinality = Number(slot0[3]);
  const unlocked = Boolean(slot0[5]);
  const spotPrice18 = sqrtPriceX96ToPrice18(sqrtPriceX96, params.usdcIsToken0, params.assetDecimals);

  let twapPrice18: bigint | null = null;
  let twapAvailable = false;

  if (params.registryAddress && params.assetAddress) {
    twapPrice18 = await readRiskPrice18(client, params.registryAddress, params.assetAddress);
    if (twapPrice18 !== null) {
      twapAvailable = true;
    }
  }

  // Fallback direct pool.observe TWAP check if Registry isn't configured for this pool (e.g., AAPLc / MSFTc)
  if (!twapAvailable && params.twapWindowSeconds > 0) {
    try {
      const [tickCumulatives] = (await readAbiContract(client, {
        address: params.poolAddress,
        abi: ABIS.AerodromeCLPool,
        functionName: "observe",
        args: [[params.twapWindowSeconds, 0]],
      })) as readonly [readonly bigint[], readonly bigint[]];

      if (tickCumulatives.length >= 2) {
        const delta = tickCumulatives[1] - tickCumulatives[0];
        const win = BigInt(params.twapWindowSeconds);
        let meanTick = Number(delta / win);
        if (delta < 0n && delta % win !== 0n) {
          meanTick -= 1;
        }
        // Compute price from meanTick using standard 1.0001^meanTick if registry didn't compute it
        const sqrtRatio = Math.pow(1.0001, meanTick / 2) * 2 ** 96;
        const approxSqrtX96 = BigInt(Math.floor(sqrtRatio));
        twapPrice18 = sqrtPriceX96ToPrice18(approxSqrtX96, params.usdcIsToken0, params.assetDecimals);
        twapAvailable = twapPrice18 > 0n;
      }
    } catch {
      twapAvailable = false;
    }
  }

  let chainlinkPrice18: bigint | null = null;
  let chainlinkUpdatedAt: number | null = null;
  if (params.chainlinkFeed && params.chainlinkFeed.toLowerCase() !== zeroAddress) {
    try {
      const [, answer, , updatedAt] = (await readAbiContract(client, {
        address: params.chainlinkFeed,
        abi: ABIS.ChainlinkAggregator,
        functionName: "latestRoundData",
      })) as readonly [bigint, bigint, bigint, bigint, bigint];
      const feedDecimals =
        params.chainlinkDecimals ??
        Number(
          await readAbiContract(client, {
            address: params.chainlinkFeed,
            abi: ABIS.ChainlinkAggregator,
            functionName: "decimals",
          })
        );
      if (answer > 0n) {
        chainlinkPrice18 =
          feedDecimals <= 18
            ? answer * 10n ** BigInt(18 - feedDecimals)
            : answer / 10n ** BigInt(feedDecimals - 18);
        chainlinkUpdatedAt = Number(updatedAt);
      }
    } catch {
      chainlinkPrice18 = null;
    }
  }

  return {
    poolAddress: params.poolAddress,
    blockNumber,
    timestamp,
    sqrtPriceX96,
    tick,
    liquidity,
    observationCardinality,
    unlocked,
    spotPrice18,
    twapPrice18,
    twapAvailable,
    chainlinkPrice18,
    chainlinkUpdatedAt,
    riskPrice18: twapPrice18,
  };
}

export async function readAssetInventory(
  client: PublicClient,
  longManager: Address,
  asset: DiscoveredAsset
) {
  const [totalLongShares, totalBorrowedShares, pendingRecallShares, recallDeficit] = await Promise.all([
    readAbiContract(client, {
      address: longManager,
      abi: ABIS.LongManager,
      functionName: "totalLongShares",
      args: [asset.address],
    }) as Promise<bigint>,
    readAbiContract(client, {
      address: longManager,
      abi: ABIS.LongManager,
      functionName: "totalBorrowedShares",
      args: [asset.address],
    }) as Promise<bigint>,
    readAbiContract(client, {
      address: longManager,
      abi: ABIS.LongManager,
      functionName: "pendingRecallShares",
      args: [asset.address],
    }) as Promise<bigint>,
    readAbiContract(client, {
      address: longManager,
      abi: ABIS.LongManager,
      functionName: "recallDeficit",
      args: [asset.address],
    }) as Promise<bigint>,
  ]);

  return {
    totalLongShares,
    totalBorrowedShares,
    pendingRecallShares,
    recallDeficit,
    freePhysicalShares: totalLongShares > totalBorrowedShares ? totalLongShares - totalBorrowedShares : 0n,
  };
}
