import type { Abi, Address, PublicClient } from "viem";

/**
 * Shared typed contract read helper over generated ABIs (avoids viem 2.58 EIP-7702 authorizationList overload ambiguity on dynamic Abi).
 */
export async function readAbiContract<T = unknown>(
  client: PublicClient,
  params: {
    address: Address;
    abi: Abi;
    functionName: string;
    args?: readonly unknown[];
  }
): Promise<T> {
  const fn = client.readContract as unknown as (p: {
    address: Address;
    abi: Abi;
    functionName: string;
    args?: readonly unknown[];
  }) => Promise<T>;
  return fn(params);
}

/**
 * Shared typed contract simulation helper over generated ABIs.
 */
export async function simulateAbiContract<T = unknown>(
  client: PublicClient,
  params: {
    address: Address;
    abi: Abi;
    functionName: string;
    args?: readonly unknown[];
    account?: Address;
  }
): Promise<{ result: T }> {
  const fn = client.simulateContract as unknown as (p: {
    address: Address;
    abi: Abi;
    functionName: string;
    args?: readonly unknown[];
    account?: Address;
  }) => Promise<{ result: T }>;
  return fn(params);
}
