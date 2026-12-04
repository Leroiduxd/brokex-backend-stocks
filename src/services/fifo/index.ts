import type { PublicClient } from "viem";
import { ABIS } from "../../blockchain/abis/index.js";
import { readAbiContract } from "../../blockchain/contracts/index.js";
import type { DiscoveredProtocol } from "../../blockchain/discovery/index.js";
import type { AppConfig } from "../../config/index.js";
import type { Repositories } from "../../database/repositories/index.js";

export class FifoService {
  constructor(
    private readonly client: PublicClient,
    private readonly protocol: DiscoveredProtocol | null,
    private readonly cfg: AppConfig,
    private readonly repos: Repositories
  ) {}

  async getOverview() {
    let queueHead = "0";
    let queueTail = "0";
    let totalQueuedShares = "0";
    let queuedWithdrawalAssetsUsdc = "0";
    let totalUnclaimedUsdc = "0";

    if (this.protocol) {
      try {
        const vault = this.protocol.contracts.vault;
        const [head, tail, qShares, qAssets, unclaimed] = await Promise.all([
          readAbiContract(this.client, { address: vault, abi: ABIS.BrokexVault, functionName: "queueHead" }) as Promise<bigint>,
          readAbiContract(this.client, { address: vault, abi: ABIS.BrokexVault, functionName: "queueTail" }) as Promise<bigint>,
          readAbiContract(this.client, { address: vault, abi: ABIS.BrokexVault, functionName: "totalQueuedShares" }) as Promise<bigint>,
          readAbiContract(this.client, { address: vault, abi: ABIS.BrokexVault, functionName: "queuedWithdrawalAssets" }) as Promise<bigint>,
          readAbiContract(this.client, { address: vault, abi: ABIS.BrokexVault, functionName: "totalUnclaimedUsdc" }) as Promise<bigint>,
        ]);
        queueHead = head.toString();
        queueTail = tail.toString();
        totalQueuedShares = qShares.toString();
        queuedWithdrawalAssetsUsdc = qAssets.toString();
        totalUnclaimedUsdc = unclaimed.toString();
      } catch {
        // fallback to DB stats
      }
    }

    const stats = this.repos.fifo.getStats(this.cfg.BASE_CHAIN_ID);
    return {
      authority: "BrokexVault",
      strictFifo: true,
      queueHead,
      queueTail,
      totalQueuedShares,
      queuedWithdrawalAssetsUsdc,
      totalUnclaimedUsdc,
      stats,
    };
  }

  async getQueue(includeCompleted = false) {
    const rows = this.repos.fifo.getQueue(this.cfg.BASE_CHAIN_ID, includeCompleted) as Array<
      Record<string, unknown>
    >;

    let lpAssetsPerShareNum = 1000n; // fallback before first convertToAssets
    if (this.protocol) {
      try {
        lpAssetsPerShareNum = (await readAbiContract(this.client, {
          address: this.protocol.contracts.vault,
          abi: ABIS.BrokexVault,
          functionName: "convertToAssets",
          args: [10n ** 9n],
        })) as bigint;
      } catch {
        // ignore
      }
    }

    let position = 1;
    return rows.map((r) => {
      const sharesRem = BigInt(String(r.shares_remaining));
      const remainingAmountUsdc = (sharesRem * lpAssetsPerShareNum) / 10n ** 9n;
      const isPending = String(r.status) !== "COMPLETED";
      const queuePosition = isPending ? position++ : null;
      return {
        ...r,
        queue_position: queuePosition,
        remaining_amount_usdc: remainingAmountUsdc.toString(),
      };
    });
  }

  getRequestById(requestId: number) {
    return this.repos.fifo.getRequestById(this.cfg.BASE_CHAIN_ID, requestId);
  }

  getHistory(limit = 50, offset = 0) {
    return this.repos.fifo.getHistory(this.cfg.BASE_CHAIN_ID, limit, offset);
  }

  getStats() {
    return this.repos.fifo.getStats(this.cfg.BASE_CHAIN_ID);
  }

  getWalletRequests(address: string) {
    return this.repos.fifo.getByWallet(this.cfg.BASE_CHAIN_ID, address);
  }
}
