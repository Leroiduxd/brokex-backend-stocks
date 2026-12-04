import { decodeEventLog, type Address, type Hex, type Log } from "viem";
import { ABIS } from "../../blockchain/abis/index.js";
import type { DiscoveredProtocol } from "../../blockchain/discovery/index.js";

export type BrokexContractName =
  | "BrokexRegistry"
  | "BrokexVault"
  | "BrokexRouter"
  | "LongManager"
  | "ShortManager";

export interface DecodedChainLog {
  contractName: BrokexContractName;
  contractAddress: Address;
  eventName: string;
  args: Record<string, unknown>;
  blockNumber: number;
  blockHash: string;
  txHash: string;
  txIndex: number;
  logIndex: number;
  topics: string[];
  data: string;
}

export function buildContractAddressMap(
  protocol: DiscoveredProtocol
): Map<string, BrokexContractName> {
  const map = new Map<string, BrokexContractName>();
  map.set(protocol.contracts.registry.toLowerCase(), "BrokexRegistry");
  map.set(protocol.contracts.vault.toLowerCase(), "BrokexVault");
  map.set(protocol.contracts.router.toLowerCase(), "BrokexRouter");
  map.set(protocol.contracts.longManager.toLowerCase(), "LongManager");
  map.set(protocol.contracts.shortManager.toLowerCase(), "ShortManager");
  return map;
}

export function decodeBrokexLog(
  log: Log,
  contractMap: Map<string, BrokexContractName>
): DecodedChainLog | null {
  const addr = log.address.toLowerCase();
  const contractName = contractMap.get(addr);
  if (!contractName) return null;
  if (!log.blockNumber || !log.blockHash || !log.transactionHash || log.logIndex === null) {
    return null;
  }

  const abi = ABIS[contractName];
  const rawTopics = (log as unknown as { topics?: [Hex, ...Hex[]] }).topics ?? [];
  if (rawTopics.length === 0) return null;
  try {
    const decoded = decodeEventLog({
      abi,
      data: log.data,
      topics: rawTopics as [Hex, ...Hex[]],
      strict: false,
    });
    const rawArgs = (decoded.args ?? {}) as Record<string, unknown>;
    return {
      contractName,
      contractAddress: log.address,
      eventName: String(decoded.eventName ?? "Unknown"),
      args: rawArgs,
      blockNumber: Number(log.blockNumber),
      blockHash: log.blockHash,
      txHash: log.transactionHash,
      txIndex: Number(log.transactionIndex ?? 0),
      logIndex: Number(log.logIndex),
      topics: rawTopics.map((t) => String(t)),
      data: log.data,
    };
  } catch {
    return null;
  }
}
