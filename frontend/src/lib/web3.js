import { ethers } from "ethers";
import GuardianPolicyABI from "./abis/GuardianPolicy.json";
import addresses from "./abis/addresses.json";

// ---------------------------------------------------
// Provider helpers
// ---------------------------------------------------

// Returns the best available injected provider.
// Prefers window.__guardianProvider which is set by useWallet via EIP-6963,
// then falls back to window.ethereum.
function getInjectedProvider() {
  if (window.__guardianProvider) return window.__guardianProvider;
  if (window.ethereum) return window.ethereum;
  throw new Error("No wallet detected. Install MetaMask.");
}

export function getBrowserProvider() {
  return new ethers.BrowserProvider(getInjectedProvider());
}

export async function getSigner() {
  const provider = getBrowserProvider();
  await provider.send("eth_requestAccounts", []);
  return provider.getSigner();
}

export async function getReadProvider() {
  try {
    return new ethers.BrowserProvider(getInjectedProvider());
  } catch {
    return new ethers.JsonRpcProvider("https://rpc.sepolia.org");
  }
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
// ---------------------------------------------------

export async function requestERC7715Permissions({ delegate, dailyLimitWei, allowedTargets, expiresAt }) {
  const provider = getInjectedProvider();

  const permissions = await provider.request({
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
            ? [{
                type: "contract-call",
                data: {
                  address: allowedTargets,
                  functions: [],
                },
                required: false,
              }]
            : []),
        ],
        expiry: expiresAt || Math.floor(Date.now() / 1000) + 86400 * 30,
      },
    ],
  });

  return permissions;
}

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
  const expiry = expiresAt ? Math.floor(new Date(expiresAt).getTime() / 1000) : 0;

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
    .map((log) => { try { return contract.interface.parseLog(log); } catch { return null; } })
    .find((e) => e?.name === "PolicyCreated");

  if (!event) throw new Error("PolicyCreated event not found in receipt");

  return {
    policyId: event.args.policyId,
    txHash: receipt.hash,
    blockNumber: receipt.blockNumber,
  };
}

export async function revokeOnChainPolicy(policyId) {
  const contract = await getGuardianContract(true);
  const tx = await contract.revokePolicy(policyId);
  return tx.wait();
}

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