import { describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, keccak256, stringToHex, type Log } from "viem";
import { ABI_MANIFEST, ABIS } from "../src/blockchain/abis/index.js";
import { openDatabase } from "../src/database/index.js";
import { createRepositories } from "../src/database/repositories/index.js";
import { buildContractAddressMap, decodeBrokexLog } from "../src/indexer/decoders/index.js";

describe("Blockchain ABIs, Event Decoding & Reorg Recovery", () => {
  it("loads complete compiler-generated ABIs and verified commit manifest", () => {
    expect(ABI_MANIFEST.sourceGitBranch).toBe("cleanup/final-contract-simplification");
    expect(ABI_MANIFEST.verifiedSimplifiedCommit).toBe("c61751cc2ada2f771a7520314c15732e5ecc3a08");

    const required = [
      "BrokexRegistry",
      "BrokexVault",
      "BrokexRouter",
      "LongManager",
      "ShortManager",
      "IBrokexRegistry",
      "IBrokexVault",
      "ILongManager",
      "IShortManager",
      "IAaveV4Hub",
      "IAaveV4Spoke",
      "AerodromeCLPool",
      "ChainlinkAggregator",
      "ERC20",
      "ERC4626",
      "EntryPoint",
      "SmartAccount",
    ] as const;

    for (const name of required) {
      expect(ABIS[name].length).toBeGreaterThan(0);
      expect(ABI_MANIFEST.contracts[name]).toBeDefined();
      expect(ABI_MANIFEST.contracts[name].abiHash).toMatch(/^0x[0-9a-f]{64}$/);
    }

    // Verify simplified contract ABI has Liquidated.backstopUsed on ShortManager and NO depositLpFee on Vault
    const vaultFns = ABIS.BrokexVault.filter((x) => x.type === "function").map((x) => (x as { name: string }).name);
    expect(vaultFns).not.toContain("depositLpFee");
    expect(vaultFns).toContain("processWithdrawals");
    expect(vaultFns).toContain("totalAssets");

    const smLiq = ABIS.ShortManager.find((x) => x.type === "event" && (x as { name: string }).name === "Liquidated") as
      | { inputs: Array<{ name: string }> }
      | undefined;
    expect(smLiq?.inputs.some((i) => i.name === "backstopUsed")).toBe(true);
  });

  it("decodes Brokex events, enforces unique (chain_id, tx_hash, log_index), and rolls back on reorg", () => {
    const db = openDatabase(":memory:");
    const repos = createRepositories(db);

    const protocolMock = {
      contracts: {
        registry: "0x0000000000000000000000000000000000000001",
        vault: "0x0000000000000000000000000000000000000002",
        router: "0x0000000000000000000000000000000000000003",
        longManager: "0x0000000000000000000000000000000000000004",
        shortManager: "0x0000000000000000000000000000000000000005",
      },
    } as never;

    const map = buildContractAddressMap(protocolMock);
    const trader = "0x1111111111111111111111111111111111111111";
    const asset = "0xb20000000000000000000078ee7ce2fE4908108C";

    const topics = encodeEventTopics({
      abi: ABIS.LongManager,
      eventName: "LongOpened",
      args: { trader, asset },
    });
    const data = encodeAbiParameters(
      [
        { type: "uint128" },
        { type: "uint16" },
        { type: "uint256" },
        { type: "uint128" },
        { type: "uint256" },
        { type: "uint256" },
      ],
      [1_000_000_000n, 20_000, 1_000_000_000n, 1_300_000_000n, 2_000_000n, 150n * 10n ** 18n]
    );

    const txHash = keccak256(stringToHex("tx-1"));
    const blockHash100 = keccak256(stringToHex("block-100"));

    const rawLog = {
      address: "0x0000000000000000000000000000000000000004",
      topics,
      data,
      blockNumber: 100n,
      blockHash: blockHash100,
      transactionHash: txHash,
      transactionIndex: 0,
      logIndex: 0,
      removed: false,
    } as unknown as Log;

    const decoded = decodeBrokexLog(rawLog, map);
    expect(decoded).not.toBeNull();
    expect(decoded?.eventName).toBe("LongOpened");
    expect(decoded?.contractName).toBe("LongManager");

    repos.blockchain.upsertBlock({
      chainId: 8453,
      blockNumber: 100,
      blockHash: blockHash100,
      parentHash: keccak256(stringToHex("block-99")),
      timestamp: 1700000100,
    });

    const firstInsert = repos.blockchain.insertChainEvent({
      chainId: 8453,
      txHash,
      logIndex: 0,
      blockNumber: 100,
      blockHash: blockHash100,
      txIndex: 0,
      blockTimestamp: 1700000100,
      contractName: decoded!.contractName,
      contractAddress: decoded!.contractAddress,
      eventName: decoded!.eventName,
      topicsJson: JSON.stringify(decoded!.topics),
      dataHex: decoded!.data,
      decodedArgsJson: "{}",
    });
    const duplicateInsert = repos.blockchain.insertChainEvent({
      chainId: 8453,
      txHash,
      logIndex: 0,
      blockNumber: 100,
      blockHash: blockHash100,
      txIndex: 0,
      blockTimestamp: 1700000100,
      contractName: decoded!.contractName,
      contractAddress: decoded!.contractAddress,
      eventName: decoded!.eventName,
      topicsJson: JSON.stringify(decoded!.topics),
      dataHex: decoded!.data,
      decodedArgsJson: "{}",
    });

    expect(firstInsert).toBe(true);
    expect(duplicateInsert).toBe(false);

    repos.trading.recordLongOpenedOrIncreased({
      chainId: 8453,
      trader,
      asset,
      marginUsdc: 1_000_000_000n,
      leverageBps: 20_000,
      borrowedUsdc: 1_000_000_000n,
      sharesReceived: 1_300_000_000n,
      openFeeUsdc: 2_000_000n,
      execPrice18: 150n * 10n ** 18n,
      isIncrease: false,
      blockNumber: 100,
      timestamp: 1700000100,
      txHash,
      logIndex: 0,
    });
    expect(repos.trading.getTrades(8453).length).toBe(1);

    // Simulate reorg rollback at block 100
    repos.blockchain.rollbackFromBlock(8453, 100);
    expect(repos.blockchain.getRecentEvents(10).length).toBe(0);
    expect(repos.trading.getTrades(8453).length).toBe(0);
    expect(repos.blockchain.getBlockHash(8453, 100)).toBeNull();
    db.close();
  });
});
