import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  http,
  parseAbi,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { ABIS } from "../src/blockchain/abis/index.js";
import { discoverProtocol } from "../src/blockchain/discovery/index.js";
import { readLongHealth, readVaultLiveSnapshot } from "../src/blockchain/readers/index.js";
import { loadConfig } from "../src/config/index.js";
import { openDatabase } from "../src/database/index.js";
import { createRepositories } from "../src/database/repositories/index.js";
import { EventProcessor } from "../src/indexer/backfill/index.js";
import { runHistoricalBackfill } from "../src/indexer/listeners/index.js";
import { SponsoredTransactionManager } from "../src/paymaster/index.js";
import { createLogger } from "../src/utils/logger.js";
import { RealtimeEventBus } from "../src/websocket/index.js";
import { FifoKeeperWorker } from "../src/workers/fifo/index.js";
import { LongLiquidationWorker } from "../src/workers/liquidation/index.js";
import { OrderExecutorWorker } from "../src/workers/order-executor/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "../..");
const OUT_DIR = path.join(REPO_ROOT, "out");

function loadOutArtifact(relPath: string): { abi: readonly unknown[]; bytecode: Hex } {
  const json = JSON.parse(fs.readFileSync(path.join(OUT_DIR, relPath), "utf8")) as {
    abi: readonly unknown[];
    bytecode: { object: string };
  };
  const bc = json.bytecode.object.startsWith("0x") ? json.bytecode.object : `0x${json.bytecode.object}`;
  return { abi: json.abi, bytecode: bc as Hex };
}

async function waitForAnvil(url: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      });
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("Anvil failed to start in time");
}

describe("Live Anvil EVM Integration: Real Brokex Contracts + Discovery + Indexer + Bots", () => {
  let anvilProc: ChildProcessWithoutNullStreams;
  const port = 18545;
  const rpcUrl = `http://127.0.0.1:${port}`;
  let publicClient: PublicClient;
  let ownerWallet: WalletClient;
  let traderWallet: WalletClient;
  let ownerAddr: Address;
  let traderAddr: Address;

  beforeAll(async () => {
    anvilProc = spawn("anvil", ["--port", String(port), "--chain-id", "8453", "--silent"]);
    await waitForAnvil(rpcUrl);

    const ownerAccount = privateKeyToAccount(
      "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
    );
    const traderAccount = privateKeyToAccount(
      "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"
    );
    ownerAddr = ownerAccount.address;
    traderAddr = traderAccount.address;

    publicClient = createPublicClient({ chain: base, cacheTime: 0, transport: http(rpcUrl) });
    ownerWallet = createWalletClient({ account: ownerAccount, chain: base, transport: http(rpcUrl) });
    traderWallet = createWalletClient({ account: traderAccount, chain: base, transport: http(rpcUrl) });
  });

  afterAll(() => {
    anvilProc?.kill("SIGTERM");
  });

  async function deployContract(relPath: string, args: unknown[] = []): Promise<Address> {
    const art = loadOutArtifact(relPath);
    const hash = await ownerWallet.deployContract({
      abi: art.abi,
      bytecode: art.bytecode,
      args,
      account: ownerWallet.account!,
      chain: base,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    return receipt.contractAddress!;
  }

  it("discovers all 5 contracts from Vault alone, indexes events, reads NAV, and dry-runs bots", async () => {
    // 1. Deploy Mock USDC (6 dec), Mock NVDAc (8 dec), Mock Chainlink ($150), Mock Aerodrome CL Pool ($150)
    const mockPrice18 = 150n * 10n ** 18n;
    const usdcAddr = await deployContract("MockERC20.sol/MockERC20.json", ["USD Coin", "USDC", 6]);
    const nvdacAddr = await deployContract("MockERC20.sol/MockERC20.json", ["NVIDIA Corp", "NVDAc", 8]);
    const clFeedAddr = await deployContract("MockChainlinkAggregator.sol/MockChainlinkAggregator.json", [
      8,
      150n * 10n ** 8n,
    ]);
    const poolAddr = await deployContract("MockAerodromeCLPool.sol/MockAerodromeCLPool.json", [
      usdcAddr,
      nvdacAddr,
      mockPrice18,
    ]);

    const mockClAbi = loadOutArtifact("MockChainlinkAggregator.sol/MockChainlinkAggregator.json").abi;
    const mockPoolAbi = loadOutArtifact("MockAerodromeCLPool.sol/MockAerodromeCLPool.json").abi;
    const mockErc20Abi = parseAbi([
      "function mint(address to, uint256 amount) external",
      "function approve(address spender, uint256 amount) external returns (bool)",
    ]);

    // Fund pool with USDC and NVDAc liquidity for swaps
    for (const [token, amt] of [
      [usdcAddr, 1_000_000n * 10n ** 6n],
      [nvdacAddr, 10_000n * 10n ** 8n],
    ] as const) {
      const tx = await ownerWallet.writeContract({
        address: token,
        abi: mockErc20Abi,
        functionName: "mint",
        args: [poolAddr, amt],
        account: ownerWallet.account!,
        chain: base,
      });
      await publicClient.waitForTransactionReceipt({ hash: tx });
    }

    // 2. Deploy the 5 real Brokex V1 contracts from compiled cleanup/final-contract-simplification artifacts
    const registryAddr = await deployContract("BrokexRegistry.sol/BrokexRegistry.json", [
      usdcAddr,
      ownerAddr,
      ownerAddr,
      "0x0000000000000000000000000000000000000000",
    ]);
    const vaultAddr = await deployContract("BrokexVault.sol/BrokexVault.json", [registryAddr]);
    const routerAddr = await deployContract("BrokexRouter.sol/BrokexRouter.json", [registryAddr]);
    const longManagerAddr = await deployContract("LongManager.sol/LongManager.json", [registryAddr]);
    const shortManagerAddr = await deployContract("ShortManager.sol/ShortManager.json", [registryAddr]);

    // Wire core contracts & initial V1 LONG-ONLY NVDAc config
    const wireTx = await ownerWallet.writeContract({
      address: registryAddr,
      abi: ABIS.BrokexRegistry,
      functionName: "setCoreContracts",
      args: [routerAddr, vaultAddr, longManagerAddr, shortManagerAddr],
      account: ownerWallet.account!,
      chain: base,
    });
    await publicClient.waitForTransactionReceipt({ hash: wireTx });

    const feeTx = await ownerWallet.writeContract({
      address: registryAddr,
      abi: ABIS.BrokexRegistry,
      functionName: "setFeeConfig",
      args: [
        {
          longOpenFeeBps: 10,
          longCloseFeeBps: 10,
          longOpenBrokexShareBps: 5000,
          longCloseBrokexShareBps: 5000,
          shortOpenFeeBps: 10,
          shortCloseFeeBps: 10,
        },
      ],
      account: ownerWallet.account!,
      chain: base,
    });
    await publicClient.waitForTransactionReceipt({ hash: feeTx });

    const rateTx = await ownerWallet.writeContract({
      address: registryAddr,
      abi: ABIS.BrokexRegistry,
      functionName: "setLongRateConfig",
      args: [{ minAprBps: 200, optimalAprBps: 800, maxAprBps: 4000, optimalUtilizationBps: 8000 }],
      account: ownerWallet.account!,
      chain: base,
    });
    await publicClient.waitForTransactionReceipt({ hash: rateTx });

    const regAssetTx = await ownerWallet.writeContract({
      address: registryAddr,
      abi: ABIS.BrokexRegistry,
      functionName: "registerAsset",
      args: [
        nvdacAddr,
        {
          pool: poolAddr,
          chainlinkFeed: clFeedAddr,
          chainlinkMaxAge: 86400,
          twapWindowSeconds: 300,
          maxDeviationBps: 200,
          minLeverageBps: 10000,
          maxLongLeverageBps: 20000,
          maxShortLeverageBps: 10000,
          longMaxLtvBps: 6000,
          longLiqLtvBps: 8000,
          shortLiqMarginBps: 1500,
          shortAprBps: 0,
          maxShortBorrowBps: 0,
          maxLiquidationSlippageBps: 500,
          assetDecimals: 8,
          feedDecimals: 8,
          usdcIsToken0: true,
          active: true,
          shortEnabled: false,
        },
      ],
      account: ownerWallet.account!,
      chain: base,
    });
    await publicClient.waitForTransactionReceipt({ hash: regAssetTx });

    // 3. Mint USDC to LP (owner) and Trader, deposit into Vault, open a 2x LONG, create a Take Profit order, request FIFO redeem
    for (const [who, amt] of [
      [ownerAddr, 100_000n * 10n ** 6n],
      [traderAddr, 50_000n * 10n ** 6n],
    ] as const) {
      const mTx = await ownerWallet.writeContract({
        address: usdcAddr,
        abi: mockErc20Abi,
        functionName: "mint",
        args: [who, amt],
        account: ownerWallet.account!,
        chain: base,
      });
      await publicClient.waitForTransactionReceipt({ hash: mTx });
    }

    const appVaultTx = await ownerWallet.writeContract({
      address: usdcAddr,
      abi: mockErc20Abi,
      functionName: "approve",
      args: [vaultAddr, 50_000n * 10n ** 6n],
      account: ownerWallet.account!,
      chain: base,
    });
    await publicClient.waitForTransactionReceipt({ hash: appVaultTx });

    const depTx = await ownerWallet.writeContract({
      address: vaultAddr,
      abi: ABIS.BrokexVault,
      functionName: "deposit",
      args: [50_000n * 10n ** 6n, ownerAddr],
      account: ownerWallet.account!,
      chain: base,
    });
    await publicClient.waitForTransactionReceipt({ hash: depTx });

    // Trader approves Router and opens 2x LONG on NVDAc ($1,000 margin -> $2,000 notional)
    const appRouterTx = await traderWallet.writeContract({
      address: usdcAddr,
      abi: mockErc20Abi,
      functionName: "approve",
      args: [routerAddr, 20_000n * 10n ** 6n],
      account: traderWallet.account!,
      chain: base,
    });
    await publicClient.waitForTransactionReceipt({ hash: appRouterTx });

    const blockNow = await publicClient.getBlock();
    const openTx = await traderWallet.writeContract({
      address: routerAddr,
      abi: ABIS.BrokexRouter,
      functionName: "openLong",
      args: [nvdacAddr, 1_000n * 10n ** 6n, 20_000, 1n, Number(blockNow.timestamp) + 600],
      account: traderWallet.account!,
      chain: base,
    });
    const openReceipt = await publicClient.waitForTransactionReceipt({ hash: openTx });
    expect(openReceipt.status).toBe("success");

    // Extract shares received from LongOpened log
    let sharesReceived = 0n;
    for (const log of openReceipt.logs) {
      if (log.address.toLowerCase() === longManagerAddr.toLowerCase()) {
        try {
          const dec = decodeEventLog({ abi: ABIS.LongManager, data: log.data, topics: log.topics });
          if (dec.eventName === "LongOpened") {
            sharesReceived = (dec.args as { sharesReceived: bigint }).sharesReceived;
          }
        } catch {
          // ignore
        }
      }
    }
    expect(sharesReceived).toBeGreaterThan(0n);

    // Create a Take Profit LONG order at $145 (already triggered at $150!)
    // + Limit Open LONG at $160 (already triggered at $150!)
    // + Limit Close LONG at $140 (already triggered at $150!)
    // + Stop Loss LONG at $120 (NOT yet triggered at $150)
    // + Cancelled order
    const tpTx = await traderWallet.writeContract({
      address: routerAddr,
      abi: ABIS.BrokexRouter,
      functionName: "createCloseOrder",
      args: [nvdacAddr, 5, sharesReceived / 4n, 145n * 10n ** 18n, 500, 0],
      account: traderWallet.account!,
      chain: base,
    });
    const tpReceipt = await publicClient.waitForTransactionReceipt({ hash: tpTx });
    expect(tpReceipt.status).toBe("success");
    expect(tpReceipt.logs.length).toBeGreaterThan(0);

    const limitOpenTx = await traderWallet.writeContract({
      address: routerAddr,
      abi: ABIS.BrokexRouter,
      functionName: "createLimitOpenOrder",
      args: [nvdacAddr, true, 500n * 10n ** 6n, 20_000, 160n * 10n ** 18n, 0],
      account: traderWallet.account!,
      chain: base,
    });
    await publicClient.waitForTransactionReceipt({ hash: limitOpenTx });

    const limitCloseTx = await traderWallet.writeContract({
      address: routerAddr,
      abi: ABIS.BrokexRouter,
      functionName: "createCloseOrder",
      args: [nvdacAddr, 2, sharesReceived / 4n, 140n * 10n ** 18n, 0, 0],
      account: traderWallet.account!,
      chain: base,
    });
    await publicClient.waitForTransactionReceipt({ hash: limitCloseTx });

    const slTx = await traderWallet.writeContract({
      address: routerAddr,
      abi: ABIS.BrokexRouter,
      functionName: "createCloseOrder",
      args: [nvdacAddr, 4, sharesReceived / 4n, 120n * 10n ** 18n, 500, 0],
      account: traderWallet.account!,
      chain: base,
    });
    await publicClient.waitForTransactionReceipt({ hash: slTx });

    const cancelableTx = await traderWallet.writeContract({
      address: routerAddr,
      abi: ABIS.BrokexRouter,
      functionName: "createLimitOpenOrder",
      args: [nvdacAddr, true, 200n * 10n ** 6n, 15_000, 140n * 10n ** 18n, 0],
      account: traderWallet.account!,
      chain: base,
    });
    await publicClient.waitForTransactionReceipt({ hash: cancelableTx });

    const cancelTx = await traderWallet.writeContract({
      address: routerAddr,
      abi: ABIS.BrokexRouter,
      functionName: "cancelOrder",
      args: [5n],
      account: traderWallet.account!,
      chain: base,
    });
    await publicClient.waitForTransactionReceipt({ hash: cancelTx });

    // LP requests FIFO withdrawal for 1000 brkUSDC
    const fifoTx = await ownerWallet.writeContract({
      address: vaultAddr,
      abi: ABIS.BrokexVault,
      functionName: "requestRedeem",
      args: [1_000n * 10n ** 9n],
      account: ownerWallet.account!,
      chain: base,
    });
    await publicClient.waitForTransactionReceipt({ hash: fifoTx });

    // 4. Test Automatic Discovery starting ONLY from BROKEX_VAULT_ADDRESS
    const logger = createLogger("silent");
    const cfg = loadConfig({
      DATABASE_PATH: ":memory:",
      BASE_RPC_URL: rpcUrl,
      BASE_WS_URL: "",
      BROKEX_VAULT_ADDRESS: vaultAddr,
      DEPLOYMENT_BLOCK: "1",
      OWNER_ADDRESS: ownerAddr,
      TREASURY_ADDRESS: ownerAddr,
      KEEPER_SMART_ACCOUNT_ADDRESS: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      KEEPER_SIGNER_PRIVATE_KEY: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
      BOT_DRY_RUN: "true",
      BOT_EXECUTION_ENABLED: "false",
    });

    const discovered = await discoverProtocol(publicClient, cfg, logger);
    expect(discovered.contracts.registry.toLowerCase()).toBe(registryAddr.toLowerCase());
    expect(discovered.contracts.router.toLowerCase()).toBe(routerAddr.toLowerCase());
    expect(discovered.contracts.longManager.toLowerCase()).toBe(longManagerAddr.toLowerCase());
    expect(discovered.contracts.shortManager.toLowerCase()).toBe(shortManagerAddr.toLowerCase());
    expect(discovered.contracts.usdc.toLowerCase()).toBe(usdcAddr.toLowerCase());
    expect(discovered.assets.length).toBe(1);
    expect(discovered.assets[0].symbol).toBe("NVDAc");
    expect(discovered.assets[0].shortEnabled).toBe(false);

    // 5. Run Backfill Indexer into SQLite
    const db = openDatabase(":memory:", logger);
    const repos = createRepositories(db);
    const bus = new RealtimeEventBus(logger);
    const processor = new EventProcessor(publicClient, discovered, repos, bus, logger, false);

    const backfillRes = await runHistoricalBackfill({
      client: publicClient,
      protocol: discovered,
      repos,
      processor,
      batchSize: 500,
      confirmations: 0,
      logger,
    });
    expect(backfillRes.eventsIndexed).toBeGreaterThan(0);

    // Verify indexed position, order, FIFO request, and Vault NAV === BrokexVault.totalAssets()
    const vaultSnap = await readVaultLiveSnapshot(publicClient, discovered, false);
    const directTotalAssets = (await publicClient.readContract({
      address: vaultAddr,
      abi: ABIS.BrokexVault,
      functionName: "totalAssets",
    })) as bigint;
    expect(vaultSnap.totalAssetsUsdc).toBe(directTotalAssets);
    expect(repos.trading.getPositions(8453, { status: "OPEN", direction: "LONG" }).length).toBe(1);
    expect(repos.trading.getOrders(8453, { status: "ACTIVE" }).length).toBe(4);
    expect(repos.trading.getOrders(8453, { status: "CANCELLED" }).length).toBe(1);
    expect(repos.fifo.getQueue(8453).length).toBe(1);

    // 6. Run Order Executor, Liquidation Bot (healthy = skipped), & FIFO Keeper in DRY-RUN mode
    const txManager = await SponsoredTransactionManager.create({
      publicClient,
      cfg,
      protocol: discovered,
      repos,
      bus,
      logger,
    });

    const liqWorker = new LongLiquidationWorker(publicClient, discovered, cfg, repos, txManager, bus, logger);
    await liqWorker.tick(); // Position is healthy at $150 -> must NOT enqueue liquidation!
    expect(
      (repos.infra.getRecentUserOps(10) as Array<{ function_name: string }>).some(
        (u) => u.function_name === "LongManager.liquidateLong"
      )
    ).toBe(false);

    const orderWorker = new OrderExecutorWorker(publicClient, discovered, cfg, repos, txManager, bus, logger);
    await orderWorker.tick();

    const fifoWorker = new FifoKeeperWorker(publicClient, discovered, cfg, repos, txManager, bus, logger);
    await fifoWorker.tick();

    // Crash NVDAc price from $150 to $80 -> position becomes liquidatable!
    const crashCl = await ownerWallet.writeContract({
      address: clFeedAddr,
      abi: mockClAbi,
      functionName: "setPrice",
      args: [80n * 10n ** 8n],
      account: ownerWallet.account!,
      chain: base,
    });
    await publicClient.waitForTransactionReceipt({ hash: crashCl });

    const crashPool = await ownerWallet.writeContract({
      address: poolAddr,
      abi: mockPoolAbi,
      functionName: "setPrice18",
      args: [80n * 10n ** 18n],
      account: ownerWallet.account!,
      chain: base,
    });
    await publicClient.waitForTransactionReceipt({ hash: crashPool });

    const health = await readLongHealth(publicClient, longManagerAddr, traderAddr, nvdacAddr);
    expect(health.liquidatable).toBe(true);

    await liqWorker.tick();

    // Verify triggered orders (TP #1, Limit Open #2, Limit Close #3), FIFO, and Liquidation passed real contract simulation,
    // while untriggered Stop Loss (#4) and cancelled order (#5) were NOT triggered!
    const userOps = repos.infra.getRecentUserOps(10) as Array<{
      op_key: string;
      function_name: string;
      execution_status: string;
      sponsorship_status: string;
    }>;
    const names = userOps.map((u) => u.function_name);
    expect(names).toContain("BrokexRouter.executeOrder");
    expect(names).toContain("BrokexVault.processWithdrawals");
    expect(names).toContain("LongManager.liquidateLong");
    expect(userOps.some((u) => u.op_key === "executeOrder:8453:1")).toBe(true);
    expect(userOps.some((u) => u.op_key === "executeOrder:8453:2")).toBe(true);
    expect(userOps.some((u) => u.op_key === "executeOrder:8453:3")).toBe(true);
    expect(userOps.some((u) => u.op_key === "executeOrder:8453:4")).toBe(false);
    expect(userOps.some((u) => u.op_key === "executeOrder:8453:5")).toBe(false);
    for (const u of userOps) {
      expect(u.execution_status).toBe("DRY_RUN");
      expect(u.sponsorship_status).toBe("DRY_RUN");
    }

    db.close();
  });
});
