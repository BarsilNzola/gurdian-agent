import { ethers } from "ethers";
import GuardianPolicyABI from "./abis/GuardianPolicy.json";
import addresses from "./abis/addresses.json";

// ---------------------------------------------------
// Provider helpers
// ---------------------------------------------------

export function getBrowserProvider() {
  if (!window.ethereum) throw new Error("No wallet detected. Install MetaMask.");
  return new ethers.BrowserProvider(window.ethereum);
}

export async function getSigner() {
  const provider = getBrowserProvider();
  return provider.getSigner();
}

export async function getReadProvider() {
  // Use browser wallet RPC if available, otherwise public fallback
  if (window.ethereum) {
    return new ethers.BrowserProvider(window.ethereum);
  }
  return new ethers.JsonRpcProvider("https://rpc.sepolia.org");
}

// ---------------------------------------------------
// Contract instances
// ---------------------------------------------------

export async function getGuardianContract(withSigner = false) {
  if (withSigner) {
    const signer = await getSigner();
    return new ethers.Contract(addresses.GuardianPolicy, GuardianPolicyABI, signer);
  }
  const provider = await getReadProvider();
  return new ethers.Contract(addresses.GuardianPolicy, GuardianPolicyABI, provider);
}

// ---------------------------------------------------
// ERC-7715 permission grant helpers
// These interact with MetaMask Smart Accounts Kit
// ---------------------------------------------------

/**
 * Request ERC-7715 permissions from MetaMask.
 * This is the core MetaMask Smart Accounts Kit integration.
 * The user approves granular permissions in the MetaMask popup.
 */
export async function requestERC7715Permissions({ delegate, dailyLimitWei, allowedTargets, expiresAt }) {
  if (!window.ethereum) throw new Error("MetaMask not found");

  // ERC-7715 wallet_grantPermissions call
  // Spec: https://eips.ethereum.org/EIPS/eip-7715
  const permissions = await window.ethereum.request({
    method: "wallet_grantPermissions",
    params: [
      {
        signer: {
          type: "account",
          data: { address: delegate },
        },
        permissions: [
          {
            type: "native-token-transfer",
            data: {
              allowance: "0x" + BigInt(dailyLimitWei).toString(16),
            },
            required: true,
          },
          ...(allowedTargets && allowedTargets.length > 0
            ? [
                {
                  type: "contract-call",
                  data: {
                    address: allowedTargets,
                    functions: [], // allow all functions on these contracts
                  },
                  required: false,
                },
              ]
            : []),
        ],
        expiry: expiresAt || Math.floor(Date.now() / 1000) + 86400 * 30, // 30 days default
      },
    ],
  });

  return permissions;
}

/**
 * Create a spending policy on-chain via the GuardianPolicy contract.
 * Called after the user grants ERC-7715 permissions in MetaMask.
 */
export async function createOnChainPolicy({
  smartAccount,
  delegate,
  dailyLimitEth,
  perTxLimitEth,
  allowedTargets,
  expiresAt,
}) {
  const contract = await getGuardianContract(true);

  const dailyLimitWei = ethers.parseEther(dailyLimitEth.toString());
  const perTxLimitWei = ethers.parseEther(perTxLimitEth.toString());
  const expiry = expiresAt
    ? Math.floor(new Date(expiresAt).getTime() / 1000)
    : 0;

  const tx = await contract.createPolicy(
    smartAccount,
    delegate,
    dailyLimitWei,
    perTxLimitWei,
    allowedTargets || [],
    expiry,
    { gasLimit: 300000 }
  );

  const receipt = await tx.wait();
  const event = receipt.logs
    .map((log) => {
      try {
        return contract.interface.parseLog(log);
      } catch {
        return null;
      }
    })
    .find((e) => e?.name === "PolicyCreated");

  if (!event) throw new Error("PolicyCreated event not found in receipt");

  return {
    policyId: event.args.policyId,
    txHash: receipt.hash,
    blockNumber: receipt.blockNumber,
  };
}

/**
 * Revoke a policy on-chain.
 */
export async function revokeOnChainPolicy(policyId) {
  const contract = await getGuardianContract(true);
  const tx = await contract.revokePolicy(policyId);
  return tx.wait();
}

/**
 * Toggle policy active state.
 */
export async function setPolicyActive(policyId, active) {
  const contract = await getGuardianContract(true);
  const tx = await contract.setPolicyActive(policyId, active);
  return tx.wait();
}

// ---------------------------------------------------
// Utils
// ---------------------------------------------------

export function formatAddress(addr) {
  if (!addr) return "";
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

export function formatEth(wei, decimals = 4) {
  if (!wei) return "0";
  try {
    const eth = Number(ethers.formatEther(BigInt(wei)));
    return eth.toFixed(decimals).replace(/\.?0+$/, "");
  } catch {
    return "0";
  }
}

export function formatDate(timestamp) {
  if (!timestamp || timestamp === "0" || timestamp === 0) return "Never";
  const d = new Date(Number(timestamp) * 1000);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function formatTimeAgo(timestamp) {
  const now = Date.now() / 1000;
  const diff = now - Number(timestamp);
  if (diff < 60) return `${Math.floor(diff)}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}
