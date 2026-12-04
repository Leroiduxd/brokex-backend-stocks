import { http, type Address, type PublicClient } from "viem";
import { createPaymasterClient, type PaymasterClient } from "viem/account-abstraction";
import type { AppConfig } from "../../config/index.js";
import type { Logger } from "../../utils/logger.js";

export interface PaymasterStatus {
  enabled: boolean;
  required: boolean;
  configured: boolean;
  healthy: boolean;
  endpointVerified: boolean;
  lastCheckedAt: number;
  error?: string;
}

export class CdpPaymasterService {
  readonly paymasterClient: PaymasterClient | null;
  private lastStatus: PaymasterStatus;

  constructor(
    private readonly publicClient: PublicClient,
    private readonly cfg: AppConfig,
    private readonly logger: Logger
  ) {
    if (cfg.CDP_PAYMASTER_URL) {
      this.paymasterClient = createPaymasterClient({
        transport: http(cfg.CDP_PAYMASTER_URL, { timeout: 15_000, retryCount: 2 }),
      });
    } else {
      this.paymasterClient = null;
    }

    this.lastStatus = {
      enabled: cfg.PAYMASTER_ENABLED,
      required: cfg.PAYMASTER_REQUIRED,
      configured: Boolean(cfg.CDP_PAYMASTER_URL),
      healthy: false,
      endpointVerified: false,
      lastCheckedAt: 0,
    };
  }

  async verifyEndpoint(entryPoint: Address): Promise<PaymasterStatus> {
    const now = Math.floor(Date.now() / 1000);
    if (!this.cfg.PAYMASTER_ENABLED) {
      this.lastStatus = {
        enabled: false,
        required: this.cfg.PAYMASTER_REQUIRED,
        configured: Boolean(this.cfg.CDP_PAYMASTER_URL),
        healthy: false,
        endpointVerified: false,
        lastCheckedAt: now,
        error: "PAYMASTER_ENABLED=false",
      };
      return this.lastStatus;
    }

    if (!this.paymasterClient || !this.cfg.CDP_PAYMASTER_URL) {
      this.lastStatus = {
        enabled: true,
        required: this.cfg.PAYMASTER_REQUIRED,
        configured: false,
        healthy: false,
        endpointVerified: false,
        lastCheckedAt: now,
        error: "CDP_PAYMASTER_URL not configured",
      };
      return this.lastStatus;
    }

    try {
      // Probe CDP endpoint with eth_supportedEntryPoints or eth_chainId
      const res = await fetch(this.cfg.CDP_PAYMASTER_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "eth_supportedEntryPoints",
          params: [],
        }),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from CDP Paymaster endpoint`);
      }
      const json = (await res.json()) as { result?: string[]; error?: { message: string } };
      if (json.error) {
        throw new Error(json.error.message);
      }
      const supported = (json.result ?? []).map((x) => x.toLowerCase());
      const verified = supported.includes(entryPoint.toLowerCase());

      this.lastStatus = {
        enabled: true,
        required: this.cfg.PAYMASTER_REQUIRED,
        configured: true,
        healthy: true,
        endpointVerified: verified,
        lastCheckedAt: now,
      };
      return this.lastStatus;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastStatus = {
        enabled: true,
        required: this.cfg.PAYMASTER_REQUIRED,
        configured: true,
        healthy: false,
        endpointVerified: false,
        lastCheckedAt: now,
        error: msg,
      };
      this.logger.warn({ err: msg }, "CDP Paymaster endpoint verification failed");
      return this.lastStatus;
    }
  }

  getStatus(): PaymasterStatus {
    return this.lastStatus;
  }
}
