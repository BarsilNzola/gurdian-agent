import { useState, useEffect, useCallback } from "react";
import { useWallet } from "../hooks/useWallet";
import { useWebSocket } from "../hooks/useWebSocket";
import { api } from "../lib/api";
import { Header } from "../components/Header";
import { PolicyCard } from "../components/PolicyCard";
import { CreatePolicyModal } from "../components/CreatePolicyModal";
import { ExecutePanel } from "../components/ExecutePanel";
import { ActivityFeed } from "../components/ActivityFeed";
import styles from "./Dashboard.module.css";

export function Dashboard() {
  const { address, connected } = useWallet();
  const [policies, setPolicies] = useState([]);
  const [selectedPolicy, setSelectedPolicy] = useState(null);
  const [showCreate, setShowCreate] = useState(false);
  const [loading, setLoading] = useState(false);
  const [systemStatus, setSystemStatus] = useState(null);
  const [activeTab, setActiveTab] = useState("execute"); // execute | activity

  const { connected: wsConnected, events: liveEvents } = useWebSocket((event) => {
    // Auto-refresh policies on relevant events
    if (["PolicyCreated", "PolicyRevoked", "ExecutionAttempted"].includes(event.type)) {
      if (address) loadPolicies(address);
    }
  });

  useEffect(() => {
    api.health().then(setSystemStatus).catch(() => {});
  }, []);

  useEffect(() => {
    if (connected && address) {
      loadPolicies(address);
    } else {
      setPolicies([]);
      setSelectedPolicy(null);
    }
  }, [address, connected]);

  const loadPolicies = useCallback(async (ownerAddr) => {
    setLoading(true);
    try {
      const res = await api.policies(ownerAddr);
      setPolicies(res.policies);
      // Keep selected policy in sync
      if (selectedPolicy) {
        const updated = res.policies.find((p) => p.policyId === selectedPolicy.policyId);
        setSelectedPolicy(updated || null);
      }
    } catch (err) {
      console.error("loadPolicies error:", err);
    } finally {
      setLoading(false);
    }
  }, [selectedPolicy]);

  const handlePolicyCreated = () => {
    setShowCreate(false);
    if (address) loadPolicies(address);
  };

  const handleRevoke = (policyId) => {
    if (selectedPolicy?.policyId === policyId) setSelectedPolicy(null);
    if (address) loadPolicies(address);
  };

  return (
    <div className={styles.root}>
      <Header wsConnected={wsConnected} />

      <div className={styles.body}>
        {/* Left sidebar: policies */}
        <aside className={styles.sidebar}>
          <div className={styles.sidebarHeader}>
            <h2 className={styles.sidebarTitle}>Policies</h2>
            {connected && (
              <button className={styles.newBtn} onClick={() => setShowCreate(true)}>
                + new
              </button>
            )}
          </div>

          {!connected && (
            <div className={styles.connectPrompt}>
              Connect your wallet to view and manage policies.
            </div>
          )}

          {connected && loading && policies.length === 0 && (
            <div className={styles.loadingPolicies}>
              <span className="spinner" />
              <span>loading policies...</span>
            </div>
          )}

          {connected && !loading && policies.length === 0 && (
            <div className={styles.noPolicies}>
              <p>No policies yet.</p>
              <button className={styles.createFirst} onClick={() => setShowCreate(true)}>
                Grant agent access
              </button>
            </div>
          )}

          <div className={styles.policyList}>
            {policies.map((p) => (
              <PolicyCard
                key={p.policyId}
                policy={p}
                selected={selectedPolicy?.policyId === p.policyId}
                onSelect={setSelectedPolicy}
                onRevoke={handleRevoke}
              />
            ))}
          </div>
        </aside>

        {/* Main content */}
        <main className={styles.main}>
          {!selectedPolicy ? (
            <div className={styles.emptyState}>
              <div className={styles.emptyContent}>
                <div className={styles.emptyGrid}>
                  <div className={styles.emptyCard}>
                    <span className={styles.emptyNum}>01</span>
                    <h3>Connect Wallet</h3>
                    <p>Connect your MetaMask to get started with smart account management.</p>
                  </div>
                  <div className={styles.emptyCard}>
                    <span className={styles.emptyNum}>02</span>
                    <h3>Grant Permissions</h3>
                    <p>Create a policy granting the AI agent scoped ERC-7715 permissions over your smart account.</p>
                  </div>
                  <div className={styles.emptyCard}>
                    <span className={styles.emptyNum}>03</span>
                    <h3>Agent Executes</h3>
                    <p>Venice AI evaluates every transaction. 1Shot relayer handles gas abstraction. All activity recorded on-chain.</p>
                  </div>
                </div>

                {systemStatus && (
                  <div className={styles.systemStatus}>
                    <div className={styles.statusItem}>
                      <span className={styles.statusLabel}>agent wallet</span>
                      <code className={styles.statusVal}>{systemStatus.agent?.address?.slice(0, 14)}...</code>
                    </div>
                    <div className={styles.statusItem}>
                      <span className={styles.statusLabel}>chain</span>
                      <span className={styles.statusVal}>{systemStatus.agent?.chainId}</span>
                    </div>
                    <div className={styles.statusItem}>
                      <span className={styles.statusLabel}>venice model</span>
                      <span className={styles.statusVal}>{systemStatus.venice?.model}</span>
                    </div>
                    <div className={styles.statusItem}>
                      <span className={styles.statusLabel}>relayer</span>
                      <span className={`${styles.statusVal} ${systemStatus.relayer?.online ? styles.online : styles.offline}`}>
                        {systemStatus.relayer?.online ? "online" : "offline"}
                      </span>
                    </div>
                    <div className={styles.statusItem}>
                      <span className={styles.statusLabel}>block</span>
                      <span className={styles.statusVal}>{systemStatus.chain?.blockNumber}</span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className={styles.policyDetail}>
              <div className={styles.detailHeader}>
                <div>
                  <h2 className={styles.detailTitle}>
                    Policy{" "}
                    <code className={styles.detailId}>{selectedPolicy.policyId.slice(0, 16)}...</code>
                  </h2>
                  <p className={styles.detailSub}>
                    Smart account {selectedPolicy.smartAccount.slice(0, 10)}... delegating to Guardian Agent
                  </p>
                </div>
                <div className={styles.tabs}>
                  <button
                    className={`${styles.tab} ${activeTab === "execute" ? styles.tabActive : ""}`}
                    onClick={() => setActiveTab("execute")}
                  >
                    Execute
                  </button>
                  <button
                    className={`${styles.tab} ${activeTab === "activity" ? styles.tabActive : ""}`}
                    onClick={() => setActiveTab("activity")}
                  >
                    Activity
                  </button>
                </div>
              </div>

              {activeTab === "execute" && (
                <ExecutePanel policy={selectedPolicy} />
              )}
              {activeTab === "activity" && (
                <ActivityFeed policy={selectedPolicy} liveEvents={liveEvents} />
              )}
            </div>
          )}
        </main>
      </div>

      {showCreate && (
        <CreatePolicyModal
          onClose={() => setShowCreate(false)}
          onCreated={handlePolicyCreated}
        />
      )}
    </div>
  );
}
