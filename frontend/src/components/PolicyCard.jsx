import { useState } from "react";
import { formatAddress, formatEth, formatDate, formatTimeAgo } from "../lib/web3";
import { revokeOnChainPolicy, setPolicyActive } from "../lib/web3";
import styles from "./PolicyCard.module.css";

export function PolicyCard({ policy, onRevoke, onSelect, selected }) {
  const [revoking, setRevoking] = useState(false);
  const [toggling, setToggling] = useState(false);

  const usedWei = BigInt(policy.dailyLimitWei) - BigInt(policy.remainingBudget);
  const usedPct = Number((usedWei * 100n) / BigInt(policy.dailyLimitWei));

  const handleRevoke = async (e) => {
    e.stopPropagation();
    if (!confirm("Permanently revoke this policy? The agent will lose all access.")) return;
    setRevoking(true);
    try {
      await revokeOnChainPolicy(policy.policyId);
      onRevoke?.(policy.policyId);
    } catch (err) {
      alert(`Revoke failed: ${err.message}`);
    } finally {
      setRevoking(false);
    }
  };

  const handleToggle = async (e) => {
    e.stopPropagation();
    setToggling(true);
    try {
      await setPolicyActive(policy.policyId, !policy.active);
      onRevoke?.(policy.policyId); // refresh
    } catch (err) {
      alert(`Toggle failed: ${err.message}`);
    } finally {
      setToggling(false);
    }
  };

  return (
    <div
      className={`${styles.card} ${selected ? styles.selected : ""} ${!policy.active ? styles.inactive : ""}`}
      onClick={() => onSelect?.(policy)}
    >
      <div className={styles.cardHeader}>
        <div className={styles.statusBadge}>
          <span className={`${styles.dot} ${policy.active ? styles.dotActive : styles.dotInactive}`} />
          {policy.active ? "active" : "paused"}
        </div>
        <span className={styles.policyId} title={policy.policyId}>
          {policy.policyId.slice(0, 10)}...
        </span>
      </div>

      <div className={styles.accounts}>
        <div className={styles.accountRow}>
          <span className={styles.label}>smart account</span>
          <span className={styles.addr}>{formatAddress(policy.smartAccount)}</span>
        </div>
        <div className={styles.accountRow}>
          <span className={styles.label}>delegate</span>
          <span className={styles.addr}>{formatAddress(policy.delegate)}</span>
        </div>
      </div>

      <div className={styles.limits}>
        <div className={styles.limitItem}>
          <span className={styles.label}>daily limit</span>
          <span className={styles.value}>{formatEth(policy.dailyLimitWei)} ETH</span>
        </div>
        <div className={styles.limitItem}>
          <span className={styles.label}>per tx</span>
          <span className={styles.value}>{formatEth(policy.perTxLimitWei)} ETH</span>
        </div>
        <div className={styles.limitItem}>
          <span className={styles.label}>expires</span>
          <span className={styles.value}>{formatDate(policy.expiresAt)}</span>
        </div>
      </div>

      <div className={styles.budgetSection}>
        <div className={styles.budgetLabels}>
          <span className={styles.label}>daily usage</span>
          <span className={styles.budgetValue}>
            {formatEth(usedWei.toString())} / {formatEth(policy.dailyLimitWei)} ETH
          </span>
        </div>
        <div className={styles.progressBar}>
          <div
            className={`${styles.progressFill} ${usedPct > 80 ? styles.progressRed : usedPct > 50 ? styles.progressAmber : ""}`}
            style={{ width: `${Math.min(usedPct, 100)}%` }}
          />
        </div>
      </div>

      {policy.allowedTargets?.length > 0 && (
        <div className={styles.targets}>
          <span className={styles.label}>allowlist ({policy.allowedTargets.length})</span>
          <div className={styles.targetList}>
            {policy.allowedTargets.slice(0, 3).map((t) => (
              <span key={t} className={styles.targetAddr}>{formatAddress(t)}</span>
            ))}
            {policy.allowedTargets.length > 3 && (
              <span className={styles.targetMore}>+{policy.allowedTargets.length - 3}</span>
            )}
          </div>
        </div>
      )}

      <div className={styles.footer}>
        <span className={styles.createdAt}>
          created {formatTimeAgo(policy.createdAt)}
        </span>
        <div className={styles.actions}>
          <button
            className={styles.toggleBtn}
            onClick={handleToggle}
            disabled={toggling}
          >
            {toggling ? <span className="spinner" /> : (policy.active ? "pause" : "resume")}
          </button>
          <button
            className={styles.revokeBtn}
            onClick={handleRevoke}
            disabled={revoking}
          >
            {revoking ? <span className="spinner" /> : "revoke"}
          </button>
        </div>
      </div>
    </div>
  );
}
