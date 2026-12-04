import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, http, keccak256, stringToHex } from "viem";
import { base } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import {
  entryPoint06Abi,
  entryPoint06Address,
  entryPoint07Abi,
  entryPoint07Address,
  toCoinbaseSmartAccount,
} from "viem/account-abstraction";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BACKEND_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(BACKEND_ROOT, "..");
const OUT_DIR = path.join(REPO_ROOT, "out");
const ABIS_DIR = path.join(BACKEND_ROOT, "src", "blockchain", "abis");

const EXPECTED_BRANCH = "cleanup/final-contract-simplification";
const EXPECTED_COMMIT = "c61751cc2ada2f771a7520314c15732e5ecc3a08";
const CHAIN_ID = Number(process.env.BASE_CHAIN_ID ?? 8453);

interface ArtifactSpec {
  name: string;
  artifactRelPath: string;
  sourcePath: string;
  category: "core" | "interface" | "library" | "token";
  envAddressKey?: string;
}

const FOUNDRY_ARTIFACTS: ArtifactSpec[] = [
  // 5 Core Brokex Contracts
  {
    name: "BrokexRegistry",
    artifactRelPath: "BrokexRegistry.sol/BrokexRegistry.json",
    sourcePath: "src/BrokexRegistry.sol",
    category: "core",
    envAddressKey: "BROKEX_REGISTRY_ADDRESS",
  },
  {
    name: "BrokexVault",
    artifactRelPath: "BrokexVault.sol/BrokexVault.json",
    sourcePath: "src/BrokexVault.sol",
    category: "core",
    envAddressKey: "BROKEX_VAULT_ADDRESS",
  },
  {
    name: "BrokexRouter",
    artifactRelPath: "BrokexRouter.sol/BrokexRouter.json",
    sourcePath: "src/BrokexRouter.sol",
    category: "core",
    envAddressKey: "BROKEX_ROUTER_ADDRESS",
  },
  {
    name: "LongManager",
    artifactRelPath: "LongManager.sol/LongManager.json",
    sourcePath: "src/LongManager.sol",
    category: "core",
    envAddressKey: "BROKEX_LONG_MANAGER_ADDRESS",
  },
  {
    name: "ShortManager",
    artifactRelPath: "ShortManager.sol/ShortManager.json",
    sourcePath: "src/ShortManager.sol",
    category: "core",
    envAddressKey: "BROKEX_SHORT_MANAGER_ADDRESS",
  },
  // Interfaces
  {
    name: "IBrokexRegistry",
    artifactRelPath: "IBrokexRegistry.sol/IBrokexRegistry.json",
    sourcePath: "src/interfaces/IBrokexRegistry.sol",
    category: "interface",
  },
  {
    name: "IBrokexVault",
    artifactRelPath: "IBrokexVault.sol/IBrokexVault.json",
    sourcePath: "src/interfaces/IBrokexVault.sol",
    category: "interface",
  },
  {
    name: "ILongManager",
    artifactRelPath: "ILongManager.sol/ILongManager.json",
    sourcePath: "src/interfaces/ILongManager.sol",
    category: "interface",
  },
  {
    name: "IShortManager",
    artifactRelPath: "IShortManager.sol/IShortManager.json",
    sourcePath: "src/interfaces/IShortManager.sol",
    category: "interface",
  },
  {
    name: "IAaveV4Hub",
    artifactRelPath: "IAaveV4.sol/IAaveV4Hub.json",
    sourcePath: "src/interfaces/IAaveV4.sol",
    category: "interface",
  },
  {
    name: "IAaveV4Spoke",
    artifactRelPath: "IAaveV4.sol/IAaveV4Spoke.json",
    sourcePath: "src/interfaces/IAaveV4.sol",
    category: "interface",
  },
  {
    name: "AerodromeCLPool",
    artifactRelPath: "IAerodromeCLPool.sol/IAerodromeCLPool.json",
    sourcePath: "src/interfaces/IAerodromeCLPool.sol",
    category: "interface",
  },
  {
    name: "IUniswapV3SwapCallback",
    artifactRelPath: "IAerodromeCLPool.sol/IUniswapV3SwapCallback.json",
    sourcePath: "src/interfaces/IAerodromeCLPool.sol",
    category: "interface",
  },
  {
    name: "ChainlinkAggregator",
    artifactRelPath: "IChainlinkAggregator.sol/IChainlinkAggregator.json",
    sourcePath: "src/interfaces/IChainlinkAggregator.sol",
    category: "interface",
  },
  {
    name: "BrokexTypes",
    artifactRelPath: "BrokexTypes.sol/BrokexTypes.json",
    sourcePath: "src/libraries/BrokexTypes.sol",
    category: "library",
  },
  // Token / Vault Standards
  {
    name: "ERC20",
    artifactRelPath: "ERC20.sol/ERC20.json",
    sourcePath: "lib/openzeppelin-contracts/contracts/token/ERC20/ERC20.sol",
    category: "token",
  },
  {
    name: "IERC20Metadata",
    artifactRelPath: "IERC20Metadata.sol/IERC20Metadata.json",
    sourcePath: "lib/openzeppelin-contracts/contracts/token/ERC20/extensions/IERC20Metadata.sol",
    category: "token",
  },
  {
    name: "ERC4626",
    artifactRelPath: "ERC4626.sol/ERC4626.json",
    sourcePath: "lib/openzeppelin-contracts/contracts/token/ERC20/extensions/ERC4626.sol",
    category: "token",
  },
];

function git(args: string[]): string {
  return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" }).trim();
}

function verifyGitState(): { branch: string; headCommit: string; verifiedSimplifiedCommit: string } {
  const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]);
  const headCommit = git(["rev-parse", "HEAD"]);

  // Verify the expected simplified commit exists in local git history and is an ancestor of HEAD
  try {
    git(["cat-file", "-e", `${EXPECTED_COMMIT}^{commit}`]);
  } catch {
    throw new Error(
      `CRITICAL: Expected simplified contract commit ${EXPECTED_COMMIT} not found in local repository. Stopping contract integration.`
    );
  }

  try {
    execFileSync("git", ["merge-base", "--is-ancestor", EXPECTED_COMMIT, "HEAD"], {
      cwd: REPO_ROOT,
      stdio: "ignore",
    });
  } catch {
    throw new Error(
      `CRITICAL: Current HEAD (${headCommit} on branch ${branch}) does not include required simplified commit ${EXPECTED_COMMIT}. Expected branch: ${EXPECTED_BRANCH}.`
    );
  }

  if (branch !== EXPECTED_BRANCH) {
    throw new Error(
      `CRITICAL: Expected git branch '${EXPECTED_BRANCH}', found '${branch}'. Do not silently substitute another branch.`
    );
  }

  return { branch, headCommit, verifiedSimplifiedCommit: EXPECTED_COMMIT };
}

function runForgeBuild(): void {
  // Compile production contracts & libraries cleanly (scripts/tests contain large stack frames requiring --via-ir)
  console.log("[ABI Gen] Compiling Solidity contracts with `forge build --skip script --skip test --skip security`...");
  execFileSync("forge", ["build", "--skip", "script", "--skip", "test", "--skip", "security"], {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });
}

function hashJson(obj: unknown): string {
  return keccak256(stringToHex(JSON.stringify(obj)));
}

function hashHex(hexStr: string | undefined | null): string | null {
  if (!hexStr || hexStr === "0x") return null;
  const normalized = hexStr.startsWith("0x") ? hexStr : `0x${hexStr}`;
  return keccak256(normalized as `0x${string}`);
}

export interface ManifestEntry {
  contractName: string;
  category: string;
  sourcePath: string;
  sourceGitBranch: string;
  sourceGitCommit: string;
  verifiedSimplifiedCommit: string;
  compilerVersion: string;
  abiFile: string;
  abiHash: string;
  bytecodeHash: string | null;
  deployedBytecodeHash: string | null;
  chainId: number;
  deployedAddress: string | null;
  deploymentBlock: number | null;
}

async function main() {
  const gitInfo = verifyGitState();
  runForgeBuild();

  fs.mkdirSync(ABIS_DIR, { recursive: true });

  const deploymentBlockEnv = process.env.DEPLOYMENT_BLOCK ? Number(process.env.DEPLOYMENT_BLOCK) : null;
  const manifestContracts: Record<string, ManifestEntry> = {};

  for (const spec of FOUNDRY_ARTIFACTS) {
    const artifactPath = path.join(OUT_DIR, spec.artifactRelPath);
    if (!fs.existsSync(artifactPath)) {
      throw new Error(`Missing Foundry artifact: ${artifactPath}`);
    }

    const raw = JSON.parse(fs.readFileSync(artifactPath, "utf8")) as {
      abi: unknown[];
      bytecode?: { object?: string };
      deployedBytecode?: { object?: string };
      metadata?: { compiler?: { version?: string } };
    };

    if (!Array.isArray(raw.abi)) {
      throw new Error(`Invalid ABI in Foundry artifact: ${artifactPath}`);
    }

    const abiFile = `${spec.name}.abi.json`;
    fs.writeFileSync(path.join(ABIS_DIR, abiFile), JSON.stringify(raw.abi, null, 2) + "\n", "utf8");

    const compilerVersion = raw.metadata?.compiler?.version ?? "0.8.24";
    const deployedAddr = spec.envAddressKey && process.env[spec.envAddressKey] ? process.env[spec.envAddressKey]! : null;

    manifestContracts[spec.name] = {
      contractName: spec.name,
      category: spec.category,
      sourcePath: spec.sourcePath,
      sourceGitBranch: gitInfo.branch,
      sourceGitCommit: gitInfo.headCommit,
      verifiedSimplifiedCommit: gitInfo.verifiedSimplifiedCommit,
      compilerVersion,
      abiFile,
      abiHash: hashJson(raw.abi),
      bytecodeHash: hashHex(raw.bytecode?.object),
      deployedBytecodeHash: hashHex(raw.deployedBytecode?.object),
      chainId: CHAIN_ID,
      deployedAddress: deployedAddr,
      deploymentBlock: deployedAddr ? deploymentBlockEnv : null,
    };
  }

  // Extract ERC-4337 EntryPoint & Coinbase Smart Account ABIs from viem/account-abstraction
  const dummyClient = createPublicClient({
    chain: base,
    transport: http(process.env.BASE_RPC_URL || "https://base-rpc.publicnode.com"),
  });
  const dummyOwner = privateKeyToAccount("0x0000000000000000000000000000000000000000000000000000000000000001");
  const coinbaseSa = await toCoinbaseSmartAccount({
    client: dummyClient,
    owners: [dummyOwner],
    version: "1.1",
  });

  const externalAbis: Array<{
    name: string;
    abi: readonly unknown[];
    sourcePath: string;
    deployedAddress: string | null;
  }> = [
    {
      name: "EntryPoint06",
      abi: entryPoint06Abi,
      sourcePath: "node_modules/viem/account-abstraction/constants/abis.ts#entryPoint06Abi",
      deployedAddress: entryPoint06Address,
    },
    {
      name: "EntryPoint07",
      abi: entryPoint07Abi,
      sourcePath: "node_modules/viem/account-abstraction/constants/abis.ts#entryPoint07Abi",
      deployedAddress: entryPoint07Address,
    },
    {
      name: "EntryPoint",
      abi: entryPoint06Abi,
      sourcePath: "node_modules/viem/account-abstraction/constants/abis.ts#entryPoint06Abi",
      deployedAddress: entryPoint06Address,
    },
    {
      name: "SmartAccount",
      abi: coinbaseSa.abi,
      sourcePath: "node_modules/viem/account-abstraction/accounts/implementations/toCoinbaseSmartAccount.ts",
      deployedAddress: process.env.KEEPER_SMART_ACCOUNT_ADDRESS || null,
    },
    {
      name: "SmartAccountFactory",
      abi: coinbaseSa.factory.abi,
      sourcePath: "node_modules/viem/account-abstraction/accounts/implementations/toCoinbaseSmartAccount.ts#factoryAbi",
      deployedAddress: coinbaseSa.factory.address,
    },
  ];

  for (const ext of externalAbis) {
    const abiFile = `${ext.name}.abi.json`;
    fs.writeFileSync(path.join(ABIS_DIR, abiFile), JSON.stringify(ext.abi, null, 2) + "\n", "utf8");
    manifestContracts[ext.name] = {
      contractName: ext.name,
      category: "account-abstraction",
      sourcePath: ext.sourcePath,
      sourceGitBranch: gitInfo.branch,
      sourceGitCommit: gitInfo.headCommit,
      verifiedSimplifiedCommit: gitInfo.verifiedSimplifiedCommit,
      compilerVersion: "viem-aa",
      abiFile,
      abiHash: hashJson(ext.abi),
      bytecodeHash: null,
      deployedBytecodeHash: null,
      chainId: CHAIN_ID,
      deployedAddress: ext.deployedAddress,
      deploymentBlock: null,
    };
  }

  const manifest = {
    schemaVersion: "1.0.0",
    generatedAt: new Date().toISOString(),
    chainId: CHAIN_ID,
    sourceGitBranch: gitInfo.branch,
    sourceGitCommit: gitInfo.headCommit,
    verifiedSimplifiedCommit: gitInfo.verifiedSimplifiedCommit,
    contracts: manifestContracts,
  };

  fs.writeFileSync(path.join(ABIS_DIR, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");

  // Generate typed index.ts loader that imports the generated .abi.json files directly
  const indexLines: string[] = [
    "// AUTO-GENERATED BY scripts/generate-abis.ts — DO NOT EDIT MANUALLY",
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "import { fileURLToPath } from 'node:url';",
    "import type { Abi } from 'viem';",
    "",
    "const __filename = fileURLToPath(import.meta.url);",
    "const __dirname = path.dirname(__filename);",
    "",
    "function loadAbiJson(filename: string): Abi {",
    "  const raw = fs.readFileSync(path.join(__dirname, filename), 'utf8');",
    "  return JSON.parse(raw) as Abi;",
    "}",
    "",
    "export const ABI_MANIFEST = JSON.parse(",
    "  fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf8')",
    ") as {",
    "  schemaVersion: string;",
    "  generatedAt: string;",
    "  chainId: number;",
    "  sourceGitBranch: string;",
    "  sourceGitCommit: string;",
    "  verifiedSimplifiedCommit: string;",
    "  contracts: Record<string, {",
    "    contractName: string;",
    "    category: string;",
    "    sourcePath: string;",
    "    sourceGitBranch: string;",
    "    sourceGitCommit: string;",
    "    verifiedSimplifiedCommit: string;",
    "    compilerVersion: string;",
    "    abiFile: string;",
    "    abiHash: string;",
    "    bytecodeHash: string | null;",
    "    deployedBytecodeHash: string | null;",
    "    chainId: number;",
    "    deployedAddress: string | null;",
    "    deploymentBlock: number | null;",
    "  }>;",
    "};",
    "",
    "export const ABIS = {",
  ];

  for (const name of Object.keys(manifestContracts)) {
    indexLines.push(`  ${name}: loadAbiJson('${name}.abi.json'),`);
  }
  indexLines.push("} as const;");
  indexLines.push("");
  indexLines.push("export type ContractAbiName = keyof typeof ABIS;");
  indexLines.push("");
  indexLines.push("export function getContractAbi(name: ContractAbiName): Abi {");
  indexLines.push("  return ABIS[name];");
  indexLines.push("}");
  indexLines.push("");

  fs.writeFileSync(path.join(ABIS_DIR, "index.ts"), indexLines.join("\n"), "utf8");
  console.log(`[ABI Gen] Generated ${Object.keys(manifestContracts).length} ABI files and manifest.json in ${ABIS_DIR}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
