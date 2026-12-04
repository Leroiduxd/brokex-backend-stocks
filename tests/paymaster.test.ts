import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPublicClient, encodeFunctionData, http as viemHttp, type Address, type PublicClient } from "viem";
import { base } from "viem/chains";
import { entryPoint06Address } from "viem/account-abstraction";
import { ABIS } from "../src/blockchain/abis/index.js";
import type { DiscoveredProtocol } from "../src/blockchain/discovery/index.js";
import { loadConfig } from "../src/config/index.js";
import { openDatabase } from "../src/database/index.js";
import { createRepositories } from "../src/database/repositories/index.js";
import {
  CdpBundlerService,
  CdpPaymasterService,
  initializeKeeperSmartAccount,
  PaymasterPolicyEngine,
  SponsoredTransactionManager,
} from "../src/paymaster/index.js";
import { createLogger } from "../src/utils/logger.js";
import { RealtimeEventBus } from "../src/websocket/index.js";

const KEEPER_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"; // Hardhat/Anvil #1 (never Wallet 1)
const OWNER_ADDR = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"; // Anvil #0

const MOCK_PROTOCOL: DiscoveredProtocol = {
  chainId: 8453,
  deploymentBlock: 1,
  discoveredAt: 1700000000,
  contracts: {
    vault: "0x1000000000000000000000000000000000000001",
    registry: "0x1000000000000000000000000000000000000002",
    router: "0x1000000000000000000000000000000000000003",
    longManager: "0x1000000000000000000000000000000000000004",
    shortManager: "0x1000000000000000000000000000000000000005",
    usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    lpToken: "0x1000000000000000000000000000000000000001",
    treasury: OWNER_ADDR,
    owner: OWNER_ADDR,
    operator: "0x0000000000000000000000000000000000000000",
    aaveSpoke: "0x0000000000000000000000000000000000000000",
    aaveHub: "0x0000000000000000000000000000000000000000",
  },
  lpTokenMetadata: { name: "Brokex USDC Vault", symbol: "brkUSDC", decimals: 9 },
  usdcMetadata: { name: "USD Coin", symbol: "USDC", decimals: 6 },
  protocolState: {
    opensPaused: false,
    globalAaveEnabled: false,
    aaveUsdcReserveId: "0",
    aaveUsdcAssetId: "0",
    feeConfig: {
      longOpenFeeBps: 10,
      longCloseFeeBps: 10,
      longOpenBrokexShareBps: 5000,
      longCloseBrokexShareBps: 5000,
      shortOpenFeeBps: 10,
      shortCloseFeeBps: 10,
    },
    longRateConfig: { minAprBps: 200, optimalAprBps: 800, maxAprBps: 4000, optimalUtilizationBps: 8000 },
    vaultAaveConfig: {
      enabled: false,
      localReserveBps: 10000,
      maxUtilStopDepositBps: 8500,
      criticalUtilWithdrawBps: 9200,
      minDepositUsdc: "0",
    },
    shortAaveConfig: {
      enabled: false,
      localReserveBps: 10000,
      maxUtilStopDepositBps: 8500,
      criticalUtilWithdrawBps: 9200,
      minDepositUsdc: "0",
    },
  },
  assets: [],
  warnings: [],
  manifestCommit: "c61751cc2ada2f771a7520314c15732e5ecc3a08",
};

describe("Coinbase Smart Account, Paymaster Policy & Bundler Compatibility", () => {
  let mockServer: http.Server;
  let mockUrl: string;
  let mockClient: PublicClient;

  beforeAll(async () => {
    // Minimal JSON-RPC mock for EntryPoint/ChainId checks + eth_getCode returning undeployed
    mockServer = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        const parsed = JSON.parse(body) as { id: number; method: string };
        let result: unknown = null;
        if (parsed.method === "eth_chainId") result = "0x2105"; // 8453
        else if (parsed.method === "eth_supportedEntryPoints") result = [entryPoint06Address];
        else if (parsed.method === "eth_getCode") result = "0x";
        else if (parsed.method === "eth_call")
          result = "0x0000000000000000000000009999999999999999999999999999999999999999";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result }));
      });
    });
    await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
    const addr = mockServer.address() as { port: number };
    mockUrl = `http://127.0.0.1:${addr.port}`;
    mockClient = createPublicClient({ chain: base, transport: viemHttp(mockUrl) });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  });

  it("initializes Coinbase Smart Account for Wallet 2 and blocks Wallet 1 owner reuse", async () => {
    const logger = createLogger("silent");
    const cfg = loadConfig({
      BASE_RPC_URL: mockUrl,
      OWNER_ADDRESS: OWNER_ADDR,
      KEEPER_SIGNER_PRIVATE_KEY: KEEPER_PK,
    });
    const sa = await initializeKeeperSmartAccount(mockClient, cfg, logger);
    expect(sa.canSign).toBe(true);
    expect(sa.entryPointAddress.toLowerCase()).toBe(entryPoint06Address.toLowerCase());
    expect(sa.smartAccountAddress).toMatch(/^0x[0-9a-fA-F]{40}$/);

    // Reject if someone accidentally passes Wallet 1 (Owner) private key as Keeper
    const badCfg = loadConfig({
      BASE_RPC_URL: mockUrl,
      OWNER_ADDRESS: OWNER_ADDR,
      KEEPER_SIGNER_PRIVATE_KEY: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80", // Anvil #0 = OWNER_ADDR
    });
    await expect(initializeKeeperSmartAccount(mockClient, badCfg, logger)).rejects.toThrow(/SECURITY VIOLATION/);
  });

  it("verifies CDP Bundler & Paymaster EntryPoint compatibility dynamically", async () => {
    const logger = createLogger("silent");
    const cfg = loadConfig({
      BASE_RPC_URL: mockUrl,
      CDP_PAYMASTER_URL: mockUrl,
      CDP_BUNDLER_URL: mockUrl,
    });
    const bundler = new CdpBundlerService(mockClient, cfg, logger);
    const paymaster = new CdpPaymasterService(mockClient, cfg, logger);

    const bStatus = await bundler.verifyStartupCompatibility(entryPoint06Address);
    const pStatus = await paymaster.verifyEndpoint(entryPoint06Address);
    expect(bStatus.healthy).toBe(true);
    expect(bStatus.compatibleWithCoinbaseSmartWallet).toBe(true);
    expect(pStatus.healthy).toBe(true);
    expect(pStatus.endpointVerified).toBe(true);
  });

  it("enforces restrictive Paymaster policies: allows 3 Keeper calls and rejects SHORT/Aave/Admin/arbitrary", () => {
    const cfg = loadConfig({
      SHORT_ENABLED: "false",
      AAVE_ENABLED: "false",
      PAYMASTER_DAILY_BUDGET_WEI: "1000000000000000",
    });
    const approvedSa = "0x9999999999999999999999999999999999999999" as Address;
    const engine = new PaymasterPolicyEngine(cfg, MOCK_PROTOCOL, approvedSa);

    const execOrderCall = encodeFunctionData({
      abi: ABIS.BrokexRouter,
      functionName: "executeOrder",
      args: [1n, 0n, 9999999999n],
    });
    const liqLongCall = encodeFunctionData({
      abi: ABIS.LongManager,
      functionName: "liquidateLong",
      args: [MOCK_PROTOCOL.contracts.usdc, OWNER_ADDR, 0n, 0n, 9999999999n],
    });
    const fifoCall = encodeFunctionData({
      abi: ABIS.BrokexVault,
      functionName: "processWithdrawals",
      args: [10n],
    });

    expect(
      engine.evaluate({
        chainId: 8453,
        smartAccount: approvedSa,
        targetContract: MOCK_PROTOCOL.contracts.router,
        calldata: execOrderCall,
      }).allowed
    ).toBe(true);

    expect(
      engine.evaluate({
        chainId: 8453,
        smartAccount: approvedSa,
        targetContract: MOCK_PROTOCOL.contracts.longManager,
        calldata: liqLongCall,
      }).allowed
    ).toBe(true);

    expect(
      engine.evaluate({
        chainId: 8453,
        smartAccount: approvedSa,
        targetContract: MOCK_PROTOCOL.contracts.vault,
        calldata: fifoCall,
      }).allowed
    ).toBe(true);

    // Reject ShortManager while SHORT_ENABLED=false
    const shortLiqCall = encodeFunctionData({
      abi: ABIS.ShortManager,
      functionName: "liquidateShort",
      args: [MOCK_PROTOCOL.contracts.usdc, OWNER_ADDR, 0n, 0n, 9999999999n],
    });
    expect(
      engine.evaluate({
        chainId: 8453,
        smartAccount: approvedSa,
        targetContract: MOCK_PROTOCOL.contracts.shortManager,
        calldata: shortLiqCall,
      }).allowed
    ).toBe(false);

    // Reject Aave rebalance while AAVE_ENABLED=false
    const aaveCall = encodeFunctionData({
      abi: ABIS.BrokexVault,
      functionName: "rebalanceAave",
    });
    expect(
      engine.evaluate({
        chainId: 8453,
        smartAccount: approvedSa,
        targetContract: MOCK_PROTOCOL.contracts.vault,
        calldata: aaveCall,
      }).allowed
    ).toBe(false);

    // Reject BrokexRegistry admin call
    const adminCall = encodeFunctionData({
      abi: ABIS.BrokexRegistry,
      functionName: "setOpensPaused",
      args: [true],
    });
    expect(
      engine.evaluate({
        chainId: 8453,
        smartAccount: approvedSa,
        targetContract: MOCK_PROTOCOL.contracts.registry,
        calldata: adminCall,
      }).allowed
    ).toBe(false);

    // Reject arbitrary external contract or wrong smart account or wrong chainId
    expect(
      engine.evaluate({
        chainId: 1,
        smartAccount: approvedSa,
        targetContract: MOCK_PROTOCOL.contracts.router,
        calldata: execOrderCall,
      }).allowed
    ).toBe(false);
    expect(
      engine.evaluate({
        chainId: 8453,
        smartAccount: OWNER_ADDR,
        targetContract: MOCK_PROTOCOL.contracts.router,
        calldata: execOrderCall,
      }).allowed
    ).toBe(false);
  });

  it("refuses unsponsored execution when PAYMASTER_REQUIRED=true and prevents duplicate opKey locks", async () => {
    const logger = createLogger("silent");
    const db = openDatabase(":memory:");
    const repos = createRepositories(db);
    const bus = new RealtimeEventBus(logger);

    const cfg = loadConfig({
      BASE_RPC_URL: mockUrl,
      OWNER_ADDRESS: OWNER_ADDR,
      KEEPER_SIGNER_PRIVATE_KEY: KEEPER_PK,
      BOT_DRY_RUN: "false",
      BOT_EXECUTION_ENABLED: "true",
      PAYMASTER_ENABLED: "true",
      PAYMASTER_REQUIRED: "true",
      CDP_PAYMASTER_URL: "", // Missing Paymaster URL!
    });

    // Stub simulateContract to succeed so we test Paymaster rejection gate directly
    const fakeSimClient = {
      ...mockClient,
      simulateContract: async () => ({ result: true }),
    } as unknown as PublicClient;

    const txManager = await SponsoredTransactionManager.create({
      publicClient: fakeSimClient,
      cfg,
      protocol: MOCK_PROTOCOL,
      repos,
      bus,
      logger,
    });

    const res1 = await txManager.executeSponsoredOperation({
      opKey: "executeOrder:8453:42",
      targetContract: MOCK_PROTOCOL.contracts.router,
      abiName: "BrokexRouter",
      functionName: "executeOrder",
      args: [42n, 0n, 9999999999n],
    });
    expect(res1.executed).toBe(false);
    expect(res1.status).toBe("REJECTED");
    expect(res1.reason).toMatch(/Paymaster\/Bundler required/);

    // Now test idempotency lock when an operation is already PENDING/DRY_RUN/SUCCESS
    repos.infra.acquireUserOpLock({
      opKey: "executeOrder:8453:99",
      chainId: 8453,
      smartAccount: txManager.accountHandle.smartAccountAddress,
      entryPoint: entryPoint06Address,
      targetContract: MOCK_PROTOCOL.contracts.router,
      functionSelector: "0x12345678",
      functionName: "BrokexRouter.executeOrder",
      calldataHex: "0x12345678",
      dryRun: false,
    });
    const resDup = await txManager.executeSponsoredOperation({
      opKey: "executeOrder:8453:99",
      targetContract: MOCK_PROTOCOL.contracts.router,
      abiName: "BrokexRouter",
      functionName: "executeOrder",
      args: [99n, 0n, 9999999999n],
    });
    expect(resDup.status).toBe("SKIPPED_LOCKED");
    db.close();
  });

  it("handles sponsored UserOperation SUCCESS, REVERTED, and sequential nonce serialization", async () => {
    const logger = createLogger("silent");
    const db = openDatabase(":memory:");
    const repos = createRepositories(db);
    const bus = new RealtimeEventBus(logger);

    let receiptSuccess = true;
    const bundlerMock = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const parsed = JSON.parse(body) as { id: number; method: string };
        let result: unknown = null;
        if (parsed.method === "eth_chainId") result = "0x2105";
        else if (parsed.method === "eth_supportedEntryPoints") result = [entryPoint06Address];
        else if (parsed.method === "eth_getCode") result = "0x6001";
        else if (parsed.method === "eth_call")
          result = "0x0000000000000000000000000000000000000000000000000000000000000001";
        else if (parsed.method === "eth_estimateUserOperationGas")
          result = { preVerificationGas: "0x5208", verificationGasLimit: "0x186a0", callGasLimit: "0x30d40" };
        else if (parsed.method === "eth_getBlockByNumber")
          result = { baseFeePerGas: "0x3b9aca00", number: "0x1", hash: "0x" + "11".repeat(32) };
        else if (parsed.method === "eth_maxPriorityFeePerGas") result = "0x3b9aca00";
        else if (parsed.method === "pm_getPaymasterStubData" || parsed.method === "pm_getPaymasterData")
          result = { paymasterAndData: "0x" + "aa".repeat(40) };
        else if (parsed.method === "eth_sendUserOperation") result = "0x" + "bb".repeat(32);
        else if (parsed.method === "eth_getUserOperationReceipt")
          result = {
            userOpHash: "0x" + "bb".repeat(32),
            entryPoint: entryPoint06Address,
            sender: "0x9999999999999999999999999999999999999999",
            nonce: "0x0",
            paymaster: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            actualGasCost: "0x2386f26fc10000",
            actualGasUsed: "0x186a0",
            success: receiptSuccess,
            reason: receiptSuccess ? undefined : "OrderConditionNotMet()",
            logs: [],
            receipt: {
              transactionHash: "0x" + "cc".repeat(32),
              transactionIndex: "0x0",
              blockHash: "0x" + "dd".repeat(32),
              blockNumber: "0x10",
              from: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
              to: entryPoint06Address,
              cumulativeGasUsed: "0x186a0",
              gasUsed: "0x186a0",
              logs: [],
              logsBloom: "0x" + "00".repeat(256),
              status: receiptSuccess ? "0x1" : "0x0",
            },
          };

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result }));
      });
    });

    await new Promise<void>((resolve) => bundlerMock.listen(0, "127.0.0.1", resolve));
    const bPort = (bundlerMock.address() as { port: number }).port;
    const bUrl = `http://127.0.0.1:${bPort}`;

    try {
      const cfg = loadConfig({
        BASE_RPC_URL: bUrl,
        CDP_PAYMASTER_URL: bUrl,
        CDP_BUNDLER_URL: bUrl,
        OWNER_ADDRESS: OWNER_ADDR,
        KEEPER_SMART_ACCOUNT_ADDRESS: "0x9999999999999999999999999999999999999999",
        KEEPER_SIGNER_PRIVATE_KEY: KEEPER_PK,
        BOT_DRY_RUN: "false",
        BOT_EXECUTION_ENABLED: "true",
        PAYMASTER_ENABLED: "true",
        PAYMASTER_REQUIRED: "true",
      });

      const bClient = createPublicClient({ chain: base, transport: viemHttp(bUrl) });
      const simClient = {
        ...bClient,
        simulateContract: async () => ({ result: true }),
      } as unknown as PublicClient;

      const txMgr = await SponsoredTransactionManager.create({
        publicClient: simClient,
        cfg,
        protocol: MOCK_PROTOCOL,
        repos,
        bus,
        logger,
      });

      receiptSuccess = true;
      const okRes = await txMgr.executeSponsoredOperation({
        opKey: "executeOrder:8453:101",
        targetContract: MOCK_PROTOCOL.contracts.router,
        abiName: "BrokexRouter",
        functionName: "executeOrder",
        args: [101n, 0n, 9999999999n],
      });
      expect(okRes.status).toBe("SUCCESS");
      expect(okRes.executed).toBe(true);
      expect(okRes.txHash).toBe("0x" + "cc".repeat(32));

      receiptSuccess = false;
      const revRes = await txMgr.executeSponsoredOperation({
        opKey: "executeOrder:8453:102",
        targetContract: MOCK_PROTOCOL.contracts.router,
        abiName: "BrokexRouter",
        functionName: "executeOrder",
        args: [102n, 0n, 9999999999n],
      });
      expect(revRes.status).toBe("REVERTED");
      expect(revRes.executed).toBe(false);
    } finally {
      await new Promise<void>((resolve) => bundlerMock.close(() => resolve()));
      db.close();
    }
  });
});
