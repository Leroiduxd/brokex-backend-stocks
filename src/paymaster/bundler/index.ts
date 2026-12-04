import { http, type Address, type PublicClient } from "viem";
import {
  createBundlerClient,
  entryPoint06Address,
  entryPoint07Address,
  type BundlerClient,
} from "viem/account-abstraction";
import type { AppConfig } from "../../config/index.js";
import type { Logger } from "../../utils/logger.js";

export interface BundlerStatus {
  configured: boolean;
  healthy: boolean;
  chainId: number | null;
  supportedEntryPoints: Address[];
  compatibleWithCoinbaseSmartWallet: boolean;
  supportsEntryPoint06: boolean;
  supportsEntryPoint07: boolean;
  lastCheckedAt: number;
  error?: string;
}

export class CdpBundlerService {
  readonly bundlerClient: BundlerClient | null;
  private lastStatus: BundlerStatus;

  constructor(
    private readonly publicClient: PublicClient,
    private readonly cfg: AppConfig,
    private readonly logger: Logger
  ) {
    const endpoint = cfg.CDP_BUNDLER_URL || cfg.CDP_PAYMASTER_URL;
    if (endpoint) {
      this.bundlerClient = createBundlerClient({
        client: publicClient as unknown as Parameters<typeof createBundlerClient>[0]["client"],
        transport: http(endpoint, { timeout: 15_000, retryCount: 2 }),
      });
    } else {
      this.bundlerClient = null;
    }

    this.lastStatus = {
      configured: Boolean(endpoint),
      healthy: false,
      chainId: null,
      supportedEntryPoints: [],
      compatibleWithCoinbaseSmartWallet: false,
      supportsEntryPoint06: false,
      supportsEntryPoint07: false,
      lastCheckedAt: 0,
    };
  }

  async verifyStartupCompatibility(expectedEntryPoint: Address): Promise<BundlerStatus> {
    const now = Math.floor(Date.now() / 1000);
    if (!this.bundlerClient) {
      this.lastStatus = {
        configured: false,
        healthy: false,
        chainId: null,
        supportedEntryPoints: [],
        compatibleWithCoinbaseSmartWallet: false,
        supportsEntryPoint06: false,
        supportsEntryPoint07: false,
        lastCheckedAt: now,
        error: "CDP_BUNDLER_URL / CDP_PAYMASTER_URL not configured",
      };
      return this.lastStatus;
    }

    try {
      const [chainId, supported] = await Promise.all([
        this.bundlerClient.getChainId(),
        this.bundlerClient.getSupportedEntryPoints(),
      ]);

      const lower = supported.map((a) => a.toLowerCase());
      const supports06 = lower.includes(entryPoint06Address.toLowerCase());
      const supports07 = lower.includes(entryPoint07Address.toLowerCase());
      const compatible = lower.includes(expectedEntryPoint.toLowerCase());

      if (chainId !== this.cfg.BASE_CHAIN_ID) {
        throw new Error(`Bundler chainId ${chainId} != expected ${this.cfg.BASE_CHAIN_ID}`);
      }
      if (!compatible) {
        this.logger.warn(
          { expectedEntryPoint, supported },
          "CDP Bundler supportedEntryPoints does not include SmartAccount EntryPoint"
        );
      }

      this.lastStatus = {
        configured: true,
        healthy: true,
        chainId,
        supportedEntryPoints: [...supported],
        compatibleWithCoinbaseSmartWallet: compatible,
        supportsEntryPoint06: supports06,
        supportsEntryPoint07: supports07,
        lastCheckedAt: now,
      };
      return this.lastStatus;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastStatus = {
        configured: true,
        healthy: false,
        chainId: null,
        supportedEntryPoints: [],
        compatibleWithCoinbaseSmartWallet: false,
        supportsEntryPoint06: false,
        supportsEntryPoint07: false,
        lastCheckedAt: now,
        error: msg,
      };
      this.logger.warn({ err: msg }, "CDP Bundler startup check failed");
      return this.lastStatus;
    }
  }

  getStatus(): BundlerStatus {
    return this.lastStatus;
  }
}
