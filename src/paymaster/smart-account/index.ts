import { zeroAddress, type Address, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { toCoinbaseSmartAccount, type ToCoinbaseSmartAccountReturnType } from "viem/account-abstraction";
import type { AppConfig } from "../../config/index.js";
import type { Logger } from "../../utils/logger.js";
import { ABIS } from "../../blockchain/abis/index.js";
import { readAbiContract } from "../../blockchain/contracts/index.js";

export interface KeeperSmartAccountHandle {
  signerAddress: Address;
  smartAccountAddress: Address;
  entryPointAddress: Address;
  entryPointVersion: string;
  isDeployed: boolean;
  smartAccount: ToCoinbaseSmartAccountReturnType | null;
  canSign: boolean;
}

export async function initializeKeeperSmartAccount(
  client: PublicClient,
  cfg: AppConfig,
  logger: Logger
): Promise<KeeperSmartAccountHandle> {
  const rawPk = cfg.KEEPER_SIGNER_PRIVATE_KEY.trim();
  const hasPk = /^0x[0-9a-fA-F]{64}$/.test(rawPk);

  if (hasPk) {
    const owner = privateKeyToAccount(rawPk as Hex);
    if (
      cfg.KEEPER_SIGNER_ADDRESS &&
      cfg.KEEPER_SIGNER_ADDRESS.toLowerCase() !== owner.address.toLowerCase()
    ) {
      throw new Error(
        `KEEPER_SIGNER_ADDRESS (${cfg.KEEPER_SIGNER_ADDRESS}) does not match derived signer address (${owner.address})`
      );
    }

    // Never allow Wallet 1 (Owner/Treasury) to be used as the automated Keeper signer
    if (
      cfg.OWNER_ADDRESS &&
      cfg.OWNER_ADDRESS.toLowerCase() === owner.address.toLowerCase()
    ) {
      throw new Error(
        "SECURITY VIOLATION: KEEPER_SIGNER must NEVER be the same address as OWNER_ADDRESS (Wallet 1 Ledger)"
      );
    }

    const smartAccount = await toCoinbaseSmartAccount({
      client: client as unknown as Parameters<typeof toCoinbaseSmartAccount>[0]["client"],
      owners: [owner],
      address: cfg.KEEPER_SMART_ACCOUNT_ADDRESS ?? undefined,
      version: "1.1",
    });

    const smartAccountAddress = await smartAccount.getAddress();
    const isDeployed = await smartAccount.isDeployed();

    // Verify smart account compatibility if already deployed
    if (isDeployed) {
      try {
        const isOwner = await readAbiContract<boolean>(client, {
          address: smartAccountAddress,
          abi: ABIS.SmartAccount,
          functionName: "isOwnerAddress",
          args: [owner.address],
        });
        if (!isOwner) {
          throw new Error(
            `Deployed SmartAccount ${smartAccountAddress} does not recognize Keeper signer ${owner.address} as an owner`
          );
        }
      } catch (err) {
        logger.warn({ err, smartAccountAddress }, "Could not verify isOwnerAddress on SmartAccount");
      }
    }

    logger.info(
      {
        signerAddress: owner.address,
        smartAccountAddress,
        entryPointAddress: smartAccount.entryPoint.address,
        entryPointVersion: smartAccount.entryPoint.version,
        isDeployed,
      },
      "Coinbase Smart Account initialized for Keeper"
    );

    return {
      signerAddress: owner.address,
      smartAccountAddress,
      entryPointAddress: smartAccount.entryPoint.address,
      entryPointVersion: smartAccount.entryPoint.version,
      isDeployed,
      smartAccount,
      canSign: true,
    };
  }

  // Read-only / dry-run mode without private key in env
  const signerAddress = cfg.KEEPER_SIGNER_ADDRESS ?? zeroAddress;
  const smartAccountAddress = cfg.KEEPER_SMART_ACCOUNT_ADDRESS ?? zeroAddress;
  let isDeployed = false;
  if (smartAccountAddress !== zeroAddress) {
    const code = await client.getCode({ address: smartAccountAddress }).catch(() => "0x");
    isDeployed = Boolean(code && code !== "0x");
  }

  logger.warn(
    { signerAddress, smartAccountAddress, isDeployed },
    "Keeper Smart Account initialized in read-only mode (no KEEPER_SIGNER_PRIVATE_KEY configured)"
  );

  return {
    signerAddress,
    smartAccountAddress,
    entryPointAddress: "0x5FF137D4b0FDCD49DcA30c7CF57E578a026d2789",
    entryPointVersion: "0.6",
    isDeployed,
    smartAccount: null,
    canSign: false,
  };
}
