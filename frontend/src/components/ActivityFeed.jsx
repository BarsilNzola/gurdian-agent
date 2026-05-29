import { useState, useEffect } from "react";
import { api } from "../lib/api";
import { formatAddress, formatEth, formatTimeAgo } from "../lib/web3";
import styles from "./ActivityFeed.module.css";

export function ActivityFeed({ policy, liveEvents }) {
  const [executions, setExecutions] = useState([]);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(false);
  const [summaryLoading, setSummaryLoading] = useState(false);

  useEffect(() => {
    if (!policy) return;
    loadExecutions();
  }, [policy?.policyId]);

  // Refresh when a new ExecutionAttempted event comes in
  useEffect(() => {
    if (!policy) return;
    const latest = liveEvents?.[0];
    if (latest?.type === "ExecutionAttempted" && latest?.data?.policyId === policy.policyId) {
      loadExecutions();
    }
  }, [liveEvents?.[0]?.timestamp]);

  const loadExecutions = async () => {
    if (!policy) return;
    setLoading(true);
    try {
      const res = await api.executions(policy.policyId);
      setExecutions(res.executions.reverse()); // newest first
    } catch (err) {
      console.error("loadExecutions error:", err);
    } finally {
      setLoading(false);
    }
  };

  const loadSummary = async () => {
    if (!policy) return;
    setSummaryLoading(true);
    try {
      const res = await api.summary(policy.policyId);
      setSummary(res.summary);
    } catch (err) {
      setSummary("Summary unavailable.");
    } finally {
      setSummaryLoading(false);
    }
  };

  if (!policy) {
    return (
      <div className={styles.empty}>
        <span>Select a policy to view activity</span>
      </div>
    );
  }

  return (
    <div className={styles.feed}>
      <div className={styles.feedHeader}>
        <h3 className={styles.feedTitle}>Activity Log</h3>
        <div className={styles.feedActions}>
          <button className={styles.refreshBtn} onClick={loadExecutions} disabled={loading}>
            {loading ? <span className="spinner" /> : "refresh"}
          </button>
          <button className={styles.summaryBtn} onClick={loadSummary} disabled={summaryLoading}>
            {summaryLoading ? <span className="spinner" /> : "AI summary"}
          </button>
        </div>
      </div>

      {summary && (
        <div className={styles.summaryBox}>
          <div className={styles.summaryLabel}>
            <span className={styles.dot} /> Venice AI summary
          </div>
          <p className={styles.summaryText}>{summary}</p>
        </div>
      )}

      {/* Live events from WebSocket */}
      {liveEvents?.filter((e) =>
        ["execution_start", "execution_complete", "evaluation"].includes(e.type) &&
        e.data?.policyId === policy.policyId
      ).slice(0, 3).map((event, i) => (
        <div key={`live-${i}`} className={`${styles.liveEvent} ${styles[`live_${event.type}`]}`}>
          <span className={styles.liveTag}>live</span>
          <span className={styles.liveType}>{event.type.replace("_", " ")}</span>
          {event.data?.target && (
            <span className={styles.liveAddr}>to {formatAddress(event.data.target)}</span>
          )}
          <span className={styles.liveTime}>{formatTimeAgo(event.timestamp / 1000)}</span>
        </div>
      ))}

      {loading && executions.length === 0 && (
        <div className={styles.loading}>
          <span className="spinner" />
          <span>loading executions...</span>
        </div>
      )}

      {!loading && executions.length === 0 && (
        <div className={styles.noActivity}>
          No executions recorded yet. Use the execute panel to trigger agent actions.
        </div>
      )}

      <div className={styles.execList}>
        {executions.map((exec, i) => (
          <div key={i} className={`${styles.execItem} ${exec.success ? styles.execSuccess : styles.execFailed}`}>
            <div className={styles.execHeader}>
              <div className={styles.execStatus}>
                <span className={`${styles.execDot} ${exec.success ? styles.dotGreen : styles.dotRed}`} />
                <span className={styles.execVerb}>{exec.success ? "executed" : "failed"}</span>
              </div>
              <span className={styles.execTime}>{formatTimeAgo(exec.executedAt)}</span>
            </div>

            <div className={styles.execDetails}>
              <div className={styles.execRow}>
                <span className={styles.execLabel}>target</span>
                <span className={styles.execVal}>{formatAddress(exec.target)}</span>
              </div>
              <div className={styles.execRow}>
                <span className={styles.execLabel}>value</span>
                <span className={styles.execVal}>{formatEth(exec.value)} ETH</span>
              </div>
            </div>

            {exec.agentReason && (
              <div className={styles.reason}>
                <span className={styles.reasonLabel}>AI reasoning:</span>
                <span className={styles.reasonText}>{exec.agentReason}</span>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
