import { useWallet } from "../hooks/useWallet";
import { formatAddress } from "../lib/web3";
import styles from "./Header.module.css";

export function Header({ wsConnected }) {
  const { address, chainId, connected, connecting, connect, switchToSepolia, isCorrectNetwork } = useWallet();

  const chainName = {
    11155111: "Sepolia",
    84532: "Base Sepolia",
    31337: "Localhost",
  }[chainId] || `Chain ${chainId}`;

  return (
    <header className={styles.header}>
      <div className={styles.left}>
        <div className={styles.logo}>
          <span className={styles.logoMark}>G</span>
          <span className={styles.logoText}>GUARDIAN AGENT</span>
        </div>
        <div className={styles.tagline}>
          AI-powered spending delegate for smart accounts
        </div>
      </div>

      <div className={styles.right}>
        <div className={styles.statusRow}>
          <div className={`${styles.dot} ${wsConnected ? styles.dotGreen : styles.dotRed}`} />
          <span className={styles.statusText}>
            {wsConnected ? "agent live" : "agent offline"}
          </span>
        </div>

        {connected && !isCorrectNetwork && (
          <button className={styles.switchBtn} onClick={switchToSepolia}>
            switch to sepolia
          </button>
        )}

        {connected ? (
          <div className={styles.walletInfo}>
            <span className={styles.chain}>{chainName}</span>
            <span className={styles.address}>{formatAddress(address)}</span>
          </div>
        ) : (
          <button
            className={styles.connectBtn}
            onClick={connect}
            disabled={connecting}
          >
            {connecting ? <span className="spinner" /> : null}
            {connecting ? "connecting..." : "connect wallet"}
          </button>
        )}
      </div>
    </header>
  );
}
