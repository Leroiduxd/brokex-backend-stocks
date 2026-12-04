import { zeroAddress, type Address, type PublicClient } from "viem";
import type { AppConfig } from "../../config/index.js";
import type { Logger } from "../../utils/logger.js";
import { ABIS, ABI_MANIFEST } from "../abis/index.js";
import { readAbiContract } from "../contracts/index.js";

export interface DiscoveredAsset {
  address: Address;
  symbol: string;
  name: string;
  assetDecimals: number;
  pool: Address;
  chainlinkFeed: Address;
  chainlinkMaxAge: number;
  twapWindowSeconds: number;
  maxDeviationBps: number;
  minLeverageBps: number;
  maxLongLeverageBps: number;
  maxShortLeverageBps: number;
  longMaxLtvBps: number;
  longLiqLtvBps: number;
  shortLiqMarginBps: number;
  shortAprBps: number;
  maxShortBorrowBps: number;
  maxLiquidationSlippageBps: number;
  feedDecimals: number;
  usdcIsToken0: boolean;
  active: boolean;
  shortEnabled: boolean;
  poolToken0: Address;
  poolToken1: Address;
  poolTickSpacing: number;
  poolFee: number;
}

export interface DiscoveredProtocol {
  chainId: number;
  deploymentBlock: number;
  discoveredAt: number;
  contracts: {
    vault: Address;
    registry: Address;
    router: Address;
    longManager: Address;
    shortManager: Address;
    usdc: Address;
    lpToken: Address;
    treasury: Address;
    owner: Address;
    operator: Address;
    aaveSpoke: Address;
    aaveHub: Address;
  };
  lpTokenMetadata: {
    name: string;
    symbol: string;
    decimals: number;
  };
  usdcMetadata: {
    name: string;
    symbol: string;
    decimals: number;
  };
  protocolState: {
    opensPaused: boolean;
    globalAaveEnabled: boolean;
    aaveUsdcReserveId: string;
    aaveUsdcAssetId: string;
    feeConfig: {
      longOpenFeeBps: number;
      longCloseFeeBps: number;
      longOpenBrokexShareBps: number;
      longCloseBrokexShareBps: number;
      shortOpenFeeBps: number;
      shortCloseFeeBps: number;
    };
    longRateConfig: {
      minAprBps: number;
      optimalAprBps: number;
      maxAprBps: number;
      optimalUtilizationBps: number;
    };
    vaultAaveConfig: {
      enabled: boolean;
      localReserveBps: number;
      maxUtilStopDepositBps: number;
      criticalUtilWithdrawBps: number;
      minDepositUsdc: string;
    };
    shortAaveConfig: {
      enabled: boolean;
      localReserveBps: number;
      maxUtilStopDepositBps: number;
      criticalUtilWithdrawBps: number;
      minDepositUsdc: string;
    };
  };
  assets: DiscoveredAsset[];
  warnings: string[];
  manifestCommit: string;
}

async function assertContractCode(
  client: PublicClient,
  address: Address,
  label: string
): Promise<void> {
  if (!address || address.toLowerCase() === zeroAddress) {
    throw new Error(`Discovery failed: ${label} resolved to zero address`);
  }
  const code = await client.getCode({ address });
  if (!code || code === "0x") {
    throw new Error(`Discovery failed: no bytecode deployed at ${label} (${address})`);
  }
}

async function readOrThrow<T>(
  label: string,
  fn: () => Promise<T>
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw new Error(
      `Discovery failed reading ${label}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

export async function discoverProtocol(
  client: PublicClient,
  cfg: AppConfig,
  logger: Logger
): Promise<DiscoveredProtocol> {
  const warnings: string[] = [];

  const chainId = await client.getChainId();
  if (chainId !== cfg.BASE_CHAIN_ID) {
    throw new Error(`Chain ID mismatch: RPC returned ${chainId}, expected ${cfg.BASE_CHAIN_ID}`);
  }

  const vaultAddress = cfg.BROKEX_VAULT_ADDRESS;
  if (!vaultAddress) {
    throw new Error(
      "Missing configuration: BROKEX_VAULT_ADDRESS is required to run automatic protocol discovery."
    );
  }

  await assertContractCode(client, vaultAddress, "BrokexVault");

  // Step 1: Discover Registry & USDC from Vault getters
  const discoveredRegistry = (await readOrThrow("BrokexVault.registry()", () =>
    readAbiContract(client, {
      address: vaultAddress,
      abi: ABIS.BrokexVault,
      functionName: "registry",
    })
  )) as Address;

  const registryAddress = cfg.BROKEX_REGISTRY_ADDRESS ?? discoveredRegistry;
  if (
    cfg.BROKEX_REGISTRY_ADDRESS &&
    cfg.BROKEX_REGISTRY_ADDRESS.toLowerCase() !== discoveredRegistry.toLowerCase()
  ) {
    throw new Error(
      `Explicit BROKEX_REGISTRY_ADDRESS (${cfg.BROKEX_REGISTRY_ADDRESS}) mismatches BrokexVault.registry() (${discoveredRegistry})`
    );
  }
  await assertContractCode(client, registryAddress, "BrokexRegistry");

  const vaultUsdc = (await readOrThrow("BrokexVault.asset()", () =>
    readAbiContract(client, {
      address: vaultAddress,
      abi: ABIS.BrokexVault,
      functionName: "asset",
    })
  )) as Address;

  const [lpName, lpSymbol, lpDecimals] = await Promise.all([
    readOrThrow("BrokexVault.name()", () =>
      readAbiContract(client, { address: vaultAddress, abi: ABIS.BrokexVault, functionName: "name" })
    ) as Promise<string>,
    readOrThrow("BrokexVault.symbol()", () =>
      readAbiContract(client, { address: vaultAddress, abi: ABIS.BrokexVault, functionName: "symbol" })
    ) as Promise<string>,
    readOrThrow("BrokexVault.decimals()", () =>
      readAbiContract(client, { address: vaultAddress, abi: ABIS.BrokexVault, functionName: "decimals" })
    ) as Promise<number>,
  ]);

  // Step 2: Discover all core contracts & roles from Registry
  const [
    regRouter,
    regVault,
    regLongManager,
    regShortManager,
    regUsdc,
    treasury,
    owner,
    operator,
    aaveSpoke,
    aaveHub,
    aaveReserveId,
    aaveAssetId,
    globalAaveEnabled,
    opensPaused,
  ] = await Promise.all([
    readOrThrow("BrokexRegistry.router()", () =>
      readAbiContract(client, { address: registryAddress, abi: ABIS.BrokexRegistry, functionName: "router" })
    ) as Promise<Address>,
    readOrThrow("BrokexRegistry.vault()", () =>
      readAbiContract(client, { address: registryAddress, abi: ABIS.BrokexRegistry, functionName: "vault" })
    ) as Promise<Address>,
    readOrThrow("BrokexRegistry.longManager()", () =>
      readAbiContract(client, { address: registryAddress, abi: ABIS.BrokexRegistry, functionName: "longManager" })
    ) as Promise<Address>,
    readOrThrow("BrokexRegistry.shortManager()", () =>
      readAbiContract(client, { address: registryAddress, abi: ABIS.BrokexRegistry, functionName: "shortManager" })
    ) as Promise<Address>,
    readOrThrow("BrokexRegistry.usdc()", () =>
      readAbiContract(client, { address: registryAddress, abi: ABIS.BrokexRegistry, functionName: "usdc" })
    ) as Promise<Address>,
    readOrThrow("BrokexRegistry.treasury()", () =>
      readAbiContract(client, { address: registryAddress, abi: ABIS.BrokexRegistry, functionName: "treasury" })
    ) as Promise<Address>,
    readOrThrow("BrokexRegistry.owner()", () =>
      readAbiContract(client, { address: registryAddress, abi: ABIS.BrokexRegistry, functionName: "owner" })
    ) as Promise<Address>,
    readOrThrow("BrokexRegistry.operator()", () =>
      readAbiContract(client, { address: registryAddress, abi: ABIS.BrokexRegistry, functionName: "operator" })
    ) as Promise<Address>,
    readOrThrow("BrokexRegistry.aaveSpoke()", () =>
      readAbiContract(client, { address: registryAddress, abi: ABIS.BrokexRegistry, functionName: "aaveSpoke" })
    ) as Promise<Address>,
    readOrThrow("BrokexRegistry.aaveHub()", () =>
      readAbiContract(client, { address: registryAddress, abi: ABIS.BrokexRegistry, functionName: "aaveHub" })
    ) as Promise<Address>,
    readOrThrow("BrokexRegistry.aaveUsdcReserveId()", () =>
      readAbiContract(client, { address: registryAddress, abi: ABIS.BrokexRegistry, functionName: "aaveUsdcReserveId" })
    ) as Promise<bigint>,
    readOrThrow("BrokexRegistry.aaveUsdcAssetId()", () =>
      readAbiContract(client, { address: registryAddress, abi: ABIS.BrokexRegistry, functionName: "aaveUsdcAssetId" })
    ) as Promise<bigint>,
    readOrThrow("BrokexRegistry.globalAaveEnabled()", () =>
      readAbiContract(client, { address: registryAddress, abi: ABIS.BrokexRegistry, functionName: "globalAaveEnabled" })
    ) as Promise<boolean>,
    readOrThrow("BrokexRegistry.opensPaused()", () =>
      readAbiContract(client, { address: registryAddress, abi: ABIS.BrokexRegistry, functionName: "opensPaused" })
    ) as Promise<boolean>,
  ]);

  if (regVault.toLowerCase() !== vaultAddress.toLowerCase()) {
    throw new Error(
      `Registry wiring mismatch: BrokexRegistry.vault() (${regVault}) != BROKEX_VAULT_ADDRESS (${vaultAddress})`
    );
  }
  if (regUsdc.toLowerCase() !== vaultUsdc.toLowerCase()) {
    throw new Error(`USDC mismatch: Registry.usdc() (${regUsdc}) != Vault.asset() (${vaultUsdc})`);
  }

  const routerAddress = cfg.BROKEX_ROUTER_ADDRESS ?? regRouter;
  const longManagerAddress = cfg.BROKEX_LONG_MANAGER_ADDRESS ?? regLongManager;
  const shortManagerAddress = cfg.BROKEX_SHORT_MANAGER_ADDRESS ?? regShortManager;

  if (cfg.BROKEX_ROUTER_ADDRESS && cfg.BROKEX_ROUTER_ADDRESS.toLowerCase() !== regRouter.toLowerCase()) {
    throw new Error(`BROKEX_ROUTER_ADDRESS mismatch: ${cfg.BROKEX_ROUTER_ADDRESS} != ${regRouter}`);
  }
  if (
    cfg.BROKEX_LONG_MANAGER_ADDRESS &&
    cfg.BROKEX_LONG_MANAGER_ADDRESS.toLowerCase() !== regLongManager.toLowerCase()
  ) {
    throw new Error(
      `BROKEX_LONG_MANAGER_ADDRESS mismatch: ${cfg.BROKEX_LONG_MANAGER_ADDRESS} != ${regLongManager}`
    );
  }
  if (
    cfg.BROKEX_SHORT_MANAGER_ADDRESS &&
    cfg.BROKEX_SHORT_MANAGER_ADDRESS.toLowerCase() !== regShortManager.toLowerCase()
  ) {
    throw new Error(
      `BROKEX_SHORT_MANAGER_ADDRESS mismatch: ${cfg.BROKEX_SHORT_MANAGER_ADDRESS} != ${regShortManager}`
    );
  }

  await Promise.all([
    assertContractCode(client, routerAddress, "BrokexRouter"),
    assertContractCode(client, longManagerAddress, "LongManager"),
    assertContractCode(client, shortManagerAddress, "ShortManager"),
    assertContractCode(client, regUsdc, "USDC"),
  ]);

  // Verify back-pointers on Router, LongManager, ShortManager -> Registry
  const [routerReg, lmReg, smReg] = await Promise.all([
    readOrThrow("BrokexRouter.registry()", () =>
      readAbiContract(client, { address: routerAddress, abi: ABIS.BrokexRouter, functionName: "registry" })
    ) as Promise<Address>,
    readOrThrow("LongManager.registry()", () =>
      readAbiContract(client, { address: longManagerAddress, abi: ABIS.LongManager, functionName: "registry" })
    ) as Promise<Address>,
    readOrThrow("ShortManager.registry()", () =>
      readAbiContract(client, { address: shortManagerAddress, abi: ABIS.ShortManager, functionName: "registry" })
    ) as Promise<Address>,
  ]);

  if (
    routerReg.toLowerCase() !== registryAddress.toLowerCase() ||
    lmReg.toLowerCase() !== registryAddress.toLowerCase() ||
    smReg.toLowerCase() !== registryAddress.toLowerCase()
  ) {
    throw new Error("Core contract back-pointer verification failed: registry() mismatch");
  }

  // Step 3: Read USDC metadata & protocol configurations
  const [usdcName, usdcSymbol, usdcDecimals, feeConfig, longRateConfig, vaultAaveCfg, shortAaveCfg, activeAssetAddrs] =
    await Promise.all([
      readOrThrow("USDC.name()", () =>
        readAbiContract(client, { address: regUsdc, abi: ABIS.IERC20Metadata, functionName: "name" })
      ) as Promise<string>,
      readOrThrow("USDC.symbol()", () =>
        readAbiContract(client, { address: regUsdc, abi: ABIS.IERC20Metadata, functionName: "symbol" })
      ) as Promise<string>,
      readOrThrow("USDC.decimals()", () =>
        readAbiContract(client, { address: regUsdc, abi: ABIS.IERC20Metadata, functionName: "decimals" })
      ) as Promise<number>,
      readOrThrow("BrokexRegistry.getFeeConfig()", () =>
        readAbiContract(client, { address: registryAddress, abi: ABIS.BrokexRegistry, functionName: "getFeeConfig" })
      ) as Promise<{
        longOpenFeeBps: number;
        longCloseFeeBps: number;
        longOpenBrokexShareBps: number;
        longCloseBrokexShareBps: number;
        shortOpenFeeBps: number;
        shortCloseFeeBps: number;
      }>,
      readOrThrow("BrokexRegistry.getLongRateConfig()", () =>
        readAbiContract(client, { address: registryAddress, abi: ABIS.BrokexRegistry, functionName: "getLongRateConfig" })
      ) as Promise<{
        minAprBps: number;
        optimalAprBps: number;
        maxAprBps: number;
        optimalUtilizationBps: number;
      }>,
      readOrThrow("BrokexRegistry.getVaultAaveConfig()", () =>
        readAbiContract(client, { address: registryAddress, abi: ABIS.BrokexRegistry, functionName: "getVaultAaveConfig" })
      ) as Promise<{
        enabled: boolean;
        localReserveBps: number;
        maxUtilStopDepositBps: number;
        criticalUtilWithdrawBps: number;
        minDepositUsdc: bigint;
      }>,
      readOrThrow("BrokexRegistry.getShortAaveConfig()", () =>
        readAbiContract(client, { address: registryAddress, abi: ABIS.BrokexRegistry, functionName: "getShortAaveConfig" })
      ) as Promise<{
        enabled: boolean;
        localReserveBps: number;
        maxUtilStopDepositBps: number;
        criticalUtilWithdrawBps: number;
        minDepositUsdc: bigint;
      }>,
      readOrThrow("BrokexRegistry.getActiveAssets()", () =>
        readAbiContract(client, { address: registryAddress, abi: ABIS.BrokexRegistry, functionName: "getActiveAssets" })
      ) as Promise<Address[]>,
    ]);

  // Step 4: Discover all registered assets and their pool + oracle configurations
  const assets: DiscoveredAsset[] = [];
  for (const assetAddr of activeAssetAddrs) {
    const assetCfg = (await readOrThrow(`BrokexRegistry.getAssetConfig(${assetAddr})`, () =>
      readAbiContract(client, {
        address: registryAddress,
        abi: ABIS.BrokexRegistry,
        functionName: "getAssetConfig",
        args: [assetAddr],
      })
    )) as {
      pool: Address;
      chainlinkFeed: Address;
      chainlinkMaxAge: number;
      twapWindowSeconds: number;
      maxDeviationBps: number;
      minLeverageBps: number;
      maxLongLeverageBps: number;
      maxShortLeverageBps: number;
      longMaxLtvBps: number;
      longLiqLtvBps: number;
      shortLiqMarginBps: number;
      shortAprBps: number;
      maxShortBorrowBps: number;
      maxLiquidationSlippageBps: number;
      assetDecimals: number;
      feedDecimals: number;
      usdcIsToken0: boolean;
      active: boolean;
      shortEnabled: boolean;
    };

    // Note: Base native stock predeploys (e.g. NVDAc 0xb200...) may return sentinel `0xef` from eth_getCode,
    // so validate via ERC20 metadata getters directly.
    const [symbol, name, poolToken0, poolToken1, poolTickSpacing, poolFee] = await Promise.all([
      readOrThrow(`ERC20(${assetAddr}).symbol()`, () =>
        readAbiContract(client, { address: assetAddr, abi: ABIS.IERC20Metadata, functionName: "symbol" })
      ) as Promise<string>,
      readOrThrow(`ERC20(${assetAddr}).name()`, () =>
        readAbiContract(client, { address: assetAddr, abi: ABIS.IERC20Metadata, functionName: "name" })
      ) as Promise<string>,
      readOrThrow(`AerodromeCLPool(${assetCfg.pool}).token0()`, () =>
        readAbiContract(client, { address: assetCfg.pool, abi: ABIS.AerodromeCLPool, functionName: "token0" })
      ) as Promise<Address>,
      readOrThrow(`AerodromeCLPool(${assetCfg.pool}).token1()`, () =>
        readAbiContract(client, { address: assetCfg.pool, abi: ABIS.AerodromeCLPool, functionName: "token1" })
      ) as Promise<Address>,
      readOrThrow(`AerodromeCLPool(${assetCfg.pool}).tickSpacing()`, () =>
        readAbiContract(client, { address: assetCfg.pool, abi: ABIS.AerodromeCLPool, functionName: "tickSpacing" })
      ) as Promise<number>,
      readOrThrow(`AerodromeCLPool(${assetCfg.pool}).fee()`, () =>
        readAbiContract(client, { address: assetCfg.pool, abi: ABIS.AerodromeCLPool, functionName: "fee" })
      ) as Promise<number>,
    ]);

    if (assetCfg.shortEnabled && !cfg.SHORT_ENABLED) {
      warnings.push(
        `Asset ${symbol} has shortEnabled=true on-chain while backend SHORT_ENABLED=false; backend will refuse SHORT operations.`
      );
    }

    assets.push({
      address: assetAddr,
      symbol,
      name,
      assetDecimals: Number(assetCfg.assetDecimals),
      pool: assetCfg.pool,
      chainlinkFeed: assetCfg.chainlinkFeed,
      chainlinkMaxAge: Number(assetCfg.chainlinkMaxAge),
      twapWindowSeconds: Number(assetCfg.twapWindowSeconds),
      maxDeviationBps: Number(assetCfg.maxDeviationBps),
      minLeverageBps: Number(assetCfg.minLeverageBps),
      maxLongLeverageBps: Number(assetCfg.maxLongLeverageBps),
      maxShortLeverageBps: Number(assetCfg.maxShortLeverageBps),
      longMaxLtvBps: Number(assetCfg.longMaxLtvBps),
      longLiqLtvBps: Number(assetCfg.longLiqLtvBps),
      shortLiqMarginBps: Number(assetCfg.shortLiqMarginBps),
      shortAprBps: Number(assetCfg.shortAprBps),
      maxShortBorrowBps: Number(assetCfg.maxShortBorrowBps),
      maxLiquidationSlippageBps: Number(assetCfg.maxLiquidationSlippageBps),
      feedDecimals: Number(assetCfg.feedDecimals),
      usdcIsToken0: Boolean(assetCfg.usdcIsToken0),
      active: Boolean(assetCfg.active),
      shortEnabled: Boolean(assetCfg.shortEnabled),
      poolToken0,
      poolToken1,
      poolTickSpacing: Number(poolTickSpacing),
      poolFee: Number(poolFee),
    });
  }

  // Enforce initial deployment guardrails
  if (globalAaveEnabled && !cfg.AAVE_ENABLED) {
    warnings.push("On-chain globalAaveEnabled=true while backend AAVE_ENABLED=false; backend will not interact with Aave.");
  }
  if (cfg.OWNER_ADDRESS && cfg.OWNER_ADDRESS.toLowerCase() !== owner.toLowerCase()) {
    warnings.push(`Configured OWNER_ADDRESS (${cfg.OWNER_ADDRESS}) differs from on-chain owner() (${owner}).`);
  }
  if (cfg.TREASURY_ADDRESS && cfg.TREASURY_ADDRESS.toLowerCase() !== treasury.toLowerCase()) {
    warnings.push(`Configured TREASURY_ADDRESS (${cfg.TREASURY_ADDRESS}) differs from on-chain treasury() (${treasury}).`);
  }

  const result: DiscoveredProtocol = {
    chainId,
    deploymentBlock: cfg.DEPLOYMENT_BLOCK,
    discoveredAt: Math.floor(Date.now() / 1000),
    contracts: {
      vault: vaultAddress,
      registry: registryAddress,
      router: routerAddress,
      longManager: longManagerAddress,
      shortManager: shortManagerAddress,
      usdc: regUsdc,
      lpToken: vaultAddress,
      treasury,
      owner,
      operator,
      aaveSpoke,
      aaveHub,
    },
    lpTokenMetadata: {
      name: lpName,
      symbol: lpSymbol,
      decimals: Number(lpDecimals),
    },
    usdcMetadata: {
      name: usdcName,
      symbol: usdcSymbol,
      decimals: Number(usdcDecimals),
    },
    protocolState: {
      opensPaused,
      globalAaveEnabled,
      aaveUsdcReserveId: aaveReserveId.toString(),
      aaveUsdcAssetId: aaveAssetId.toString(),
      feeConfig: {
        longOpenFeeBps: Number(feeConfig.longOpenFeeBps),
        longCloseFeeBps: Number(feeConfig.longCloseFeeBps),
        longOpenBrokexShareBps: Number(feeConfig.longOpenBrokexShareBps),
        longCloseBrokexShareBps: Number(feeConfig.longCloseBrokexShareBps),
        shortOpenFeeBps: Number(feeConfig.shortOpenFeeBps),
        shortCloseFeeBps: Number(feeConfig.shortCloseFeeBps),
      },
      longRateConfig: {
        minAprBps: Number(longRateConfig.minAprBps),
        optimalAprBps: Number(longRateConfig.optimalAprBps),
        maxAprBps: Number(longRateConfig.maxAprBps),
        optimalUtilizationBps: Number(longRateConfig.optimalUtilizationBps),
      },
      vaultAaveConfig: {
        enabled: Boolean(vaultAaveCfg.enabled),
        localReserveBps: Number(vaultAaveCfg.localReserveBps),
        maxUtilStopDepositBps: Number(vaultAaveCfg.maxUtilStopDepositBps),
        criticalUtilWithdrawBps: Number(vaultAaveCfg.criticalUtilWithdrawBps),
        minDepositUsdc: vaultAaveCfg.minDepositUsdc.toString(),
      },
      shortAaveConfig: {
        enabled: Boolean(shortAaveCfg.enabled),
        localReserveBps: Number(shortAaveCfg.localReserveBps),
        maxUtilStopDepositBps: Number(shortAaveCfg.maxUtilStopDepositBps),
        criticalUtilWithdrawBps: Number(shortAaveCfg.criticalUtilWithdrawBps),
        minDepositUsdc: shortAaveCfg.minDepositUsdc.toString(),
      },
    },
    assets,
    warnings,
    manifestCommit: ABI_MANIFEST.verifiedSimplifiedCommit,
  };

  logger.info(
    {
      vault: result.contracts.vault,
      registry: result.contracts.registry,
      router: result.contracts.router,
      longManager: result.contracts.longManager,
      shortManager: result.contracts.shortManager,
      assetCount: result.assets.length,
      warnings: result.warnings,
    },
    "Protocol discovery complete"
  );

  return result;
}
