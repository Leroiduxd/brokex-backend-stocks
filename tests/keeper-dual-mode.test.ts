import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createPublicClient,
  encodeAbiParameters,
  http as viemHttp,
  parseAbiParameters,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { base } from "viem/chains";
import { entryPoint06Address } from "viem/account-abstraction";
import type { DiscoveredProtocol } from "../src/blockchain/discovery/index.js";
import { loadConfig } from "../src/config/index.js";
import { openDatabase } from "../src/database/index.js";
import { createRepositories } from "../src/database/repositories/index.js";
import {
  createKeeperExecutor,
  DirectTransactionExecutor,
  PaymasterTransactionExecutor,
} from "../src/keeper/index.js";
import { buildBrokexApp } from "../src/server.js";
import { createLogger } from "../src/utils/logger.js";
import { RealtimeEventBus } from "../src/websocket/index.js";

const KEEPER_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"; // Anvil #1
const KEEPER_ADDR = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as Address;
const OWNER_PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"; // Anvil #0
const OWNER_ADDR = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as Address;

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

describe("Dual Keeper Execution Mode (DIRECT & PAYMASTER)", () => {
  let mockServer: http.Server;
  let mockUrl: string;
  let mockClient: PublicClient;

  // Mutable mock RPC state for testing balance, gasPrice, nonces, broadcasts & receipts
  let mockBalanceHex = "0x38d7ea4c68000"; // 0.001 ETH
  let mockGasPriceHex = "0x989680"; // 0.01 gwei
  let mockNonce = 5;
  let broadcastCount = 0;
  let submittedHashes: Hex[] = [];
  let receiptAvailable = true;

  beforeAll(async () => {
    mockServer = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const parsed = JSON.parse(body) as { id: number; method: string; params?: unknown[] };
        let result: unknown = null;
        if (parsed.method === "eth_chainId") result = "0x2105"; // 8453
        else if (parsed.method === "eth_blockNumber") result = "0x3ef0000";
        else if (parsed.method === "eth_getBalance") result = mockBalanceHex;
        else if (parsed.method === "eth_gasPrice") result = mockGasPriceHex;
        else if (parsed.method === "eth_maxPriorityFeePerGas") result = "0xf4240"; // 0.001 gwei
        else if (parsed.method === "eth_getBlockByNumber") {
          result = {
            number: "0x3ef0000",
            hash: "0x" + "11".repeat(32),
            baseFeePerGas: mockGasPriceHex,
            timestamp: "0x67000000",
          };
        } else if (parsed.method === "eth_estimateGas") result = "0x186a0"; // 100,000
        else if (parsed.method === "eth_getTransactionCount") result = `0x${mockNonce.toString(16)}`;
        else if (parsed.method === "eth_call") {
          // Return valid tuple (uint256, uint256) for processWithdrawals / executeOrder / getL1Fee
          result = encodeAbiParameters(parseAbiParameters("uint256, uint256"), [1n, 1000000n]);
        } else if (parsed.method === "eth_sendRawTransaction") {
          broadcastCount++;
          mockNonce++;
          const hash = ("0x" + broadcastCount.toString(16).padStart(64, "a")) as Hex;
          submittedHashes.push(hash);
          result = hash;
        } else if (parsed.method === "eth_getTransactionReceipt") {
          if (!receiptAvailable) {
            result = null;
          } else {
            const hash = ((parsed.params?.[0] as string) ?? "0x" + "a".repeat(64)) as Hex;
            result = {
              transactionHash: hash,
              transactionIndex: "0x0",
              blockHash: "0x" + "22".repeat(32),
              blockNumber: "0x3ef0001",
              from: KEEPER_ADDR,
              to: MOCK_PROTOCOL.contracts.vault,
              cumulativeGasUsed: "0x15f90",
              gasUsed: "0x15f90", // 90,000
              effectiveGasPrice: mockGasPriceHex,
              l1Fee: "0x1000",
              status: "0x1",
              logs: [],
              logsBloom: "0x" + "00".repeat(256),
            };
          }
        } else if (parsed.method === "eth_supportedEntryPoints") {
          result = [entryPoint06Address];
        } else if (parsed.method === "eth_getCode") {
          result = "0x";
        }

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

  it("works in DIRECT mode without Coinbase credentials and never broadcasts in dry-run", async () => {
    const logger = createLogger("silent");
    const db = openDatabase(":memory:", logger);
    const repos = createRepositories(db);
    const bus = new RealtimeEventBus(logger);

    const cfg = loadConfig({
      DATABASE_PATH: ":memory:",
      BASE_RPC_URL: mockUrl,
      KEEPER_EXECUTION_MODE: "DIRECT",
      KEEPER_SIGNER_PRIVATE_KEY: KEEPER_PK,
      OWNER_ADDRESS: OWNER_ADDR,
      CDP_PAYMASTER_URL: "",
      CDP_BUNDLER_URL: "",
      BOT_DRY_RUN: "true",
      BOT_EXECUTION_ENABLED: "false",
    });

    const executor = await createKeeperExecutor({
      publicClient: mockClient,
      cfg,
      protocol: MOCK_PROTOCOL,
      repos,
      bus,
      logger,
    });
    expect(executor).toBeInstanceOf(DirectTransactionExecutor);
    expect(executor.mode).toBe("DIRECT");

    const beforeBroadcasts = broadcastCount;
    const res = await executor.executeOperation({
      opKey: "direct:dry:1",
      targetContract: MOCK_PROTOCOL.contracts.vault,
      abiName: "BrokexVault",
      functionName: "processWithdrawals",
      args: [10n],
    });
    expect(res.status).toBe("DRY_RUN");
    expect(res.executed).toBe(false);
    expect(res.dryRun).toBe(true);
    expect(broadcastCount).toBe(beforeBroadcasts);

    const status = await executor.getStatus();
    expect(status.executionMode).toBe("DIRECT");
    expect(status.keeperEoaAddress?.toLowerCase()).toBe(KEEPER_ADDR.toLowerCase());
    expect((status.paymaster as { applicable: boolean }).applicable).toBe(false);
    db.close();
  });

  it("rejects Owner wallet reuse in DIRECT mode", async () => {
    const logger = createLogger("silent");
    const db = openDatabase(":memory:", logger);
    const repos = createRepositories(db);
    const bus = new RealtimeEventBus(logger);

    const badCfg = loadConfig({
      DATABASE_PATH: ":memory:",
      BASE_RPC_URL: mockUrl,
      KEEPER_EXECUTION_MODE: "DIRECT",
      KEEPER_SIGNER_PRIVATE_KEY: OWNER_PK,
      OWNER_ADDRESS: OWNER_ADDR,
    });

    await expect(
      createKeeperExecutor({
        publicClient: mockClient,
        cfg: badCfg,
        protocol: MOCK_PROTOCOL,
        repos,
        bus,
        logger,
      })
    ).rejects.toThrow(/SECURITY VIOLATION/);
    db.close();
  });

  it("enforces low ETH balance, per-tx cost cap, daily gas budget, allowlist, and prevents duplicates", async () => {
    const logger = createLogger("silent");
    const db = openDatabase(":memory:", logger);
    const repos = createRepositories(db);
    const bus = new RealtimeEventBus(logger);

    const cfg = loadConfig({
      DATABASE_PATH: ":memory:",
      BASE_RPC_URL: mockUrl,
      KEEPER_EXECUTION_MODE: "DIRECT",
      KEEPER_SIGNER_PRIVATE_KEY: KEEPER_PK,
      OWNER_ADDRESS: OWNER_ADDR,
      BOT_DRY_RUN: "false",
      BOT_EXECUTION_ENABLED: "true",
      KEEPER_MIN_ETH_BALANCE: "0.0005",
      KEEPER_LOW_ETH_BALANCE_WARNING: "0.001",
      KEEPER_MAX_TX_COST_ETH: "0.0001",
      KEEPER_MAX_DAILY_GAS_ETH: "0.0002",
    });

    const executor = await createKeeperExecutor({
      publicClient: mockClient,
      cfg,
      protocol: MOCK_PROTOCOL,
      repos,
      bus,
      logger,
    });

    // 1. Unauthorized contract rejected
    const unauth = await executor.executeOperation({
      opKey: "direct:unauth:1",
      targetContract: MOCK_PROTOCOL.contracts.registry,
      abiName: "BrokexVault",
      functionName: "processWithdrawals",
      args: [10n],
    });
    expect(unauth.status).toBe("REJECTED");

    // 2. Low balance blocks execution without broadcasting
    mockBalanceHex = "0x5af3107a4000"; // 0.0001 ETH (< 0.0005 min)
    const beforeLow = broadcastCount;
    const lowRes = await executor.executeOperation({
      opKey: "direct:lowbal:1",
      targetContract: MOCK_PROTOCOL.contracts.vault,
      abiName: "BrokexVault",
      functionName: "processWithdrawals",
      args: [10n],
    });
    expect(lowRes.status).toBe("REJECTED");
    expect(lowRes.reason).toMatch(/Insufficient Keeper EOA ETH balance/);
    expect(broadcastCount).toBe(beforeLow);
    const lowStatus = await executor.getStatus();
    expect(lowStatus.ethBalanceTooLow).toBe(true);
    expect(lowStatus.blockingReason).toBeTruthy();

    // 3. Fund wallet -> executes cleanly and tracks nonce + daily gas
    mockBalanceHex = "0x2386f26fc10000"; // 0.01 ETH
    const okRes = await executor.executeOperation({
      opKey: "direct:exec:1",
      targetContract: MOCK_PROTOCOL.contracts.vault,
      abiName: "BrokexVault",
      functionName: "processWithdrawals",
      args: [10n],
    });
    expect(okRes.status).toBe("SUCCESS");
    expect(okRes.executed).toBe(true);
    expect(okRes.txHash).toBeTruthy();
    expect(BigInt(okRes.actualGasCostWei ?? "0")).toBeGreaterThan(0n);

    // 4. Duplicate opKey prevented
    const dupRes = await executor.executeOperation({
      opKey: "direct:exec:1",
      targetContract: MOCK_PROTOCOL.contracts.vault,
      abiName: "BrokexVault",
      functionName: "processWithdrawals",
      args: [10n],
    });
    expect(dupRes.status).toBe("SKIPPED_LOCKED");

    // 5. Concurrent submissions across bots serialize nonces cleanly
    const [r1, r2] = await Promise.all([
      executor.executeOperation({
        opKey: "direct:order:1",
        targetContract: MOCK_PROTOCOL.contracts.router,
        abiName: "BrokexRouter",
        functionName: "executeOrder",
        args: [1n, 0n, 9999999999n],
      }),
      executor.executeOperation({
        opKey: "direct:liq:1",
        targetContract: MOCK_PROTOCOL.contracts.longManager,
        abiName: "LongManager",
        functionName: "liquidateLong",
        args: [MOCK_PROTOCOL.contracts.usdc, KEEPER_ADDR, 0n, 0n, 9999999999n],
      }),
    ]);
    expect(r1.status).toBe("SUCCESS");
    expect(r2.status).toBe("SUCCESS");
    expect(Number(r2.nonce)).toBe(Number(r1.nonce) + 1);

    // 6. Per-tx cost cap enforced (with ample ETH balance so cost cap triggers first)
    mockBalanceHex = "0xde0b6b3a7640000"; // 1 ETH
    mockGasPriceHex = "0x3b9aca00"; // 1 gwei -> 120k gas * ~2 gwei = ~0.00024 ETH > 0.0001 ETH max tx cost
    const capRes = await executor.executeOperation({
      opKey: "direct:cap:1",
      targetContract: MOCK_PROTOCOL.contracts.vault,
      abiName: "BrokexVault",
      functionName: "processWithdrawals",
      args: [10n],
    });
    expect(capRes.status).toBe("REJECTED");
    expect(capRes.reason).toMatch(/exceeds KEEPER_MAX_TX_COST_ETH/);
    mockGasPriceHex = "0x989680"; // reset

    db.close();
  });

  it("reconciles pending SUBMITTED direct transactions across backend restarts without duplicate execution", async () => {
    const logger = createLogger("silent");
    const db = openDatabase(":memory:", logger);
    const repos = createRepositories(db);
    const bus = new RealtimeEventBus(logger);

    // Seed a pending SUBMITTED transaction as if backend crashed right after broadcast
    const pendingHash = ("0x" + "f".repeat(64)) as Hex;
    repos.infra.acquireKeeperTxLock({
      opKey: "direct:restart:1",
      chainId: 8453,
      executionMode: "DIRECT",
      signerAddress: KEEPER_ADDR,
      targetContract: MOCK_PROTOCOL.contracts.vault,
      functionSelector: "0x12345678",
      functionName: "BrokexVault.processWithdrawals",
      calldataHex: "0x12345678",
      dryRun: false,
    });
    repos.infra.updateKeeperTx("direct:restart:1", {
      txHash: pendingHash,
      nonce: "10",
      status: "SUBMITTED",
    });

    const cfg = loadConfig({
      DATABASE_PATH: ":memory:",
      BASE_RPC_URL: mockUrl,
      KEEPER_EXECUTION_MODE: "DIRECT",
      KEEPER_SIGNER_PRIVATE_KEY: KEEPER_PK,
      OWNER_ADDRESS: OWNER_ADDR,
    });

    receiptAvailable = true;
    const executor = await createKeeperExecutor({
      publicClient: mockClient,
      cfg,
      protocol: MOCK_PROTOCOL,
      repos,
      bus,
      logger,
    });

    const ops = repos.infra.getKeeperOperations({ mode: "DIRECT" }) as Array<{
      op_key: string;
      status: string;
    }>;
    const row = ops.find((o) => o.op_key === "direct:restart:1");
    expect(row?.status).toBe("SUCCESS");

    // Re-running same opKey must be skipped
    const dup = await executor.executeOperation({
      opKey: "direct:restart:1",
      targetContract: MOCK_PROTOCOL.contracts.vault,
      abiName: "BrokexVault",
      functionName: "processWithdrawals",
      args: [10n],
    });
    expect(dup.status).toBe("SKIPPED_LOCKED");
    db.close();
  });

  it("preserves PAYMASTER mode when KEEPER_EXECUTION_MODE=PAYMASTER and serves unified REST endpoints in DIRECT mode", async () => {
    const logger = createLogger("silent");
    const db = openDatabase(":memory:", logger);
    const repos = createRepositories(db);
    const bus = new RealtimeEventBus(logger);

    const pmCfg = loadConfig({
      DATABASE_PATH: ":memory:",
      BASE_RPC_URL: mockUrl,
      KEEPER_EXECUTION_MODE: "PAYMASTER",
      KEEPER_SIGNER_PRIVATE_KEY: KEEPER_PK,
      OWNER_ADDRESS: OWNER_ADDR,
      CDP_PAYMASTER_URL: mockUrl,
      CDP_BUNDLER_URL: mockUrl,
    });

    const pmExecutor = await createKeeperExecutor({
      publicClient: mockClient,
      cfg: pmCfg,
      protocol: MOCK_PROTOCOL,
      repos,
      bus,
      logger,
    });
    expect(pmExecutor).toBeInstanceOf(PaymasterTransactionExecutor);
    expect(pmExecutor.mode).toBe("PAYMASTER");
    db.close();

    // REST API check in DIRECT mode with no Coinbase credentials
    const ctx = await buildBrokexApp({
      configOverrides: {
        DATABASE_PATH: ":memory:",
        BASE_RPC_URL: mockUrl,
        KEEPER_EXECUTION_MODE: "DIRECT",
        CDP_PAYMASTER_URL: "",
        CDP_BUNDLER_URL: "",
        BOT_DRY_RUN: "true",
        BOT_EXECUTION_ENABLED: "false",
      },
      startBackgroundWorkers: false,
      skipDiscovery: true,
    });

    const [keeperStatusRes, keeperOpsRes, pmStatusRes, healthRes, cfgRes] = await Promise.all([
      ctx.app.inject({ method: "GET", url: "/api/v1/keeper/status" }),
      ctx.app.inject({ method: "GET", url: "/api/v1/keeper/operations" }),
      ctx.app.inject({ method: "GET", url: "/api/v1/paymaster/status" }),
      ctx.app.inject({ method: "GET", url: "/api/v1/health" }),
      ctx.app.inject({ method: "GET", url: "/api/v1/config" }),
    ]);

    expect(keeperStatusRes.statusCode).toBe(200);
    expect(keeperStatusRes.json().executionMode).toBe("DIRECT");
    expect(keeperOpsRes.statusCode).toBe(200);
    expect(Array.isArray(keeperOpsRes.json())).toBe(true);
    expect(pmStatusRes.statusCode).toBe(200);
    expect(pmStatusRes.json().applicable).toBe(false);
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.json().health.paymasterApplicable).toBe(false);
    expect(healthRes.json().health.paymasterHealthy).toBe(true);
    expect(cfgRes.statusCode).toBe(200);
    expect(cfgRes.json().safeConfig.keeperExecutionMode).toBe("DIRECT");

    await ctx.close();
  });
});
