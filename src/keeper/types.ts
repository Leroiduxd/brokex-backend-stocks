import type { Address } from "viem";

export type KeeperExecutionMode = "DIRECT" | "PAYMASTER";

export interface KeeperOperationInput {
  opKey: string;
  targetContract: Address;
  abiName: "BrokexRouter" | "LongManager" | "BrokexVault";
  functionName: "executeOrder" | "liquidateLong" | "processWithdrawals";
  args: readonly unknown[];
}

export interface KeeperExecutionResult {
  opKey: string;
  mode: KeeperExecutionMode;
  executed: boolean;
  dryRun: boolean;
  status:
    | "DRY_RUN"
    | "SUCCESS"
    | "REVERTED"
    | "REJECTED"
    | "SKIPPED_LOCKED"
    | "SIMULATION_FAILED"
    | "FAILED"
    | "DROPPED";
  userOpHash?: string;
  txHash?: string;
  nonce?: string;
  blockNumber?: number;
  gasUsed?: string;
  l1FeeWei?: string;
  estimatedMaxCostWei?: string;
  actualGasCostWei?: string;
  reason?: string;
}

export interface KeeperStatusSnapshot {
  executionMode: KeeperExecutionMode;
  keeperEoaAddress: Address | null;
  smartAccountAddress: Address | null;
  ethBalanceWei: string;
  ethBalanceFormatted: string;
  ethBalanceWarning: boolean;
  ethBalanceTooLow: boolean;
  canSign: boolean;
  executionEnabled: boolean;
  dryRun: boolean;
  currentGasPriceWei: string | null;
  dailyGasSpentWei: string;
  dailyGasBudgetWei: string;
  remainingDailyGasBudgetWei: string;
  maxTxCostWei: string;
  minEthBalanceWei: string;
  lowEthBalanceWarningWei: string;
  successfulTransactions: number;
  failedTransactions: number;
  pendingTransactions: number;
  dryRunTransactions: number;
  lastSuccessfulOrderExecution: unknown | null;
  lastSuccessfulLiquidation: unknown | null;
  lastSuccessfulFifoProcessing: unknown | null;
  blockingReason: string | null;
  paymaster: Record<string, unknown>;
}

export interface KeeperTransactionExecutor {
  readonly mode: KeeperExecutionMode;
  getExecutionAccountAddress(): Address;
  getKeeperEoaAddress(): Address | null;
  executeOperation(input: KeeperOperationInput): Promise<KeeperExecutionResult>;
  getStatus(): Promise<KeeperStatusSnapshot>;
  getPaymasterCompatStatus(): Record<string, unknown>;
  setOnOperationExecuted?(cb: () => Promise<void> | void): void;
}
