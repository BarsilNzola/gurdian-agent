import { useState, useEffect, useCallback, useRef } from "react";

export function useWallet() {
  const [address, setAddress] = useState(null);
  const [chainId, setChainId] = useState(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState(null);
  const providerRef = useRef(null);

  // EIP-6963: listen for wallet announcements (works with new MetaMask versions)
  useEffect(() => {
    const handleAnnounce = (event) => {
      // Store the first announced provider (MetaMask)
      if (!providerRef.current) {
        providerRef.current = event.detail.provider;
        window.__guardianProvider = event.detail.provider;
      }
    };

    window.addEventListener("eip6963:announceProvider", handleAnnounce);
    // Ask wallets to announce themselves
    window.dispatchEvent(new Event("eip6963:requestProvider"));

    return () => window.removeEventListener("eip6963:announceProvider", handleAnnounce);
  }, []);

  // Get the best available provider
  const getProvider = useCallback(() => {
    // Prefer EIP-6963 announced provider, fall back to window.ethereum
    return providerRef.current || window.ethereum || null;
  }, []);

  // Check if already connected on mount
  useEffect(() => {
    const check = async () => {
      const provider = getProvider();
      if (!provider) return;
      try {
        const accounts = await provider.request({ method: "eth_accounts" });
        if (accounts.length > 0) {
          setAddress(accounts[0]);
          const cId = await provider.request({ method: "eth_chainId" });
          setChainId(parseInt(cId, 16));
        }
      } catch {}
    };

    // Delay slightly to let EIP-6963 announcements arrive
    const t = setTimeout(check, 200);
    return () => clearTimeout(t);
  }, [getProvider]);

  // Listen for account/chain changes
  useEffect(() => {
    const provider = getProvider();
    if (!provider) return;

    const handleAccountsChanged = (accounts) => {
      setAddress(accounts.length > 0 ? accounts[0] : null);
    };
    const handleChainChanged = (cId) => {
      setChainId(parseInt(cId, 16));
    };

    provider.on?.("accountsChanged", handleAccountsChanged);
    provider.on?.("chainChanged", handleChainChanged);

    return () => {
      provider.removeListener?.("accountsChanged", handleAccountsChanged);
      provider.removeListener?.("chainChanged", handleChainChanged);
    };
  }, [getProvider]);

  const connect = useCallback(async () => {
    setConnecting(true);
    setError(null);

    try {
      const provider = getProvider();

      if (!provider) {
        setError("MetaMask not detected. Please install MetaMask.");
        return;
      }

      let accounts;

      // Try standard method first
      try {
        accounts = await provider.request({ method: "eth_requestAccounts" });
      } catch (err) {
        if (err.code === 4001) {
          // User rejected
          return;
        }
        // If standard method fails with "Unexpected error", try legacy enable()
        if (typeof provider.enable === "function") {
          try {
            accounts = await provider.enable();
          } catch (enableErr) {
            if (enableErr.code === 4001) return;
            throw enableErr;
          }
        } else {
          throw err;
        }
      }

      if (!accounts || accounts.length === 0) {
        setError("No accounts returned from wallet.");
        return;
      }

      setAddress(accounts[0]);
      const cId = await provider.request({ method: "eth_chainId" });
      setChainId(parseInt(cId, 16));

    } catch (err) {
      console.error("[useWallet] connect error:", err);
      setError(err.message || "Failed to connect wallet");
    } finally {
      setConnecting(false);
    }
  }, [getProvider]);

  const disconnect = useCallback(() => {
    setAddress(null);
    setChainId(null);
  }, []);

  const switchToSepolia = useCallback(async () => {
    const provider = getProvider();
    if (!provider) return;
    try {
      await provider.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: "0xaa36a7" }],
      });
    } catch (err) {
      if (err.code === 4902) {
        await provider.request({
          method: "wallet_addEthereumChain",
          params: [{
            chainId: "0xaa36a7",
            chainName: "Sepolia",
            nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
            rpcUrls: ["https://rpc.sepolia.org"],
            blockExplorerUrls: ["https://sepolia.etherscan.io"],
          }],
        });
      }
    }
  }, [getProvider]);

  const isCorrectNetwork = chainId === 11155111 || chainId === 84532 || chainId === 31337;

  return {
    address,
    chainId,
    connecting,
    error,
    connected: !!address,
    isCorrectNetwork,
    connect,
    disconnect,
    switchToSepolia,
    getProvider,
  };
}