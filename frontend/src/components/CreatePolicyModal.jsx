import { useState, useEffect } from "react";
import { createOnChainPolicy, requestERC7715Permissions } from "../lib/web3";
import { api } from "../lib/api";
import { useWallet } from "../hooks/useWallet";
import styles from "./CreatePolicyModal.module.css";

const STEPS = ["configure", "erc7715", "on_chain", "done"];

export function CreatePolicyModal({ onClose, onCreated }) {
  const { address } = useWallet();

  const [step, setStep] = useState("configure");
  const [agentAddress, setAgentAddress] = useState("");
  const [error, setError] = useState(null);
  const [policyResult, setPolicyResult] = useState(null);

  const [form, setForm] = useState({
    smartAccount: "",
    dailyLimitEth: "0.05",
    perTxLimitEth: "0.01",
    allowedTargets: "",
    expiresAt: "",
    useCustomDelegate: false,
    customDelegate: "",
  });

  useEffect(() => {
    api.agentAddress().then((r) => setAgentAddress(r.address)).catch(() => {});
  }, []);

  const update = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const toggle = (key) => () => setForm((f) => ({ ...f, [key]: !f[key] }));

  const delegate = form.useCustomDelegate ? form.customDelegate : agentAddress;

  const allowedTargetsArray = form.allowedTargets
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.startsWith("0x"));

  const handleSubmit = async () => {
    setError(null);

    if (!form.smartAccount) {
      return setError("Smart account address is required");
    }
    if (!delegate) {
      return setError("Delegate address not loaded. Check backend is running.");
    }
    if (parseFloat(form.perTxLimitEth) > parseFloat(form.dailyLimitEth)) {
      return setError("Per-tx limit cannot exceed daily limit");
    }

    // Step 1: ERC-7715 MetaMask permission grant
    setStep("erc7715");
    try {
      await requestERC7715Permissions({
        delegate,
        dailyLimitWei: (parseFloat(form.dailyLimitEth) * 1e18).toString(),
        allowedTargets: allowedTargetsArray,
        expiresAt: form.expiresAt
          ? Math.floor(new Date(form.expiresAt).getTime() / 1000)
          : 0,
      });
    } catch (err) {
      // ERC-7715 may not be supported on all MetaMask versions yet
      // We proceed with on-chain policy creation as the core mechanism
      console.warn("[ERC-7715] Permission grant failed or not supported:", err.message);
    }

    // Step 2: On-chain policy creation via GuardianPolicy contract
    setStep("on_chain");
    try {
      const result = await createOnChainPolicy({
        smartAccount: form.smartAccount,
        delegate,
        dailyLimitEth: form.dailyLimitEth,
        perTxLimitEth: form.perTxLimitEth,
        allowedTargets: allowedTargetsArray,
        expiresAt: form.expiresAt || null,
      });

      setPolicyResult(result);
      setStep("done");
      onCreated?.(result);
    } catch (err) {
      setError(`On-chain transaction failed: ${err.message}`);
      setStep("configure");
    }
  };

  const stepIndex = STEPS.indexOf(step);

  return (
    <div className={styles.overlay} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className={styles.modal}>
        <div className={styles.modalHeader}>
          <div>
            <h2 className={styles.title}>Grant Agent Access</h2>
            <p className={styles.subtitle}>
              Configure spending permissions for the Guardian AI agent
            </p>
          </div>
          <button className={styles.closeBtn} onClick={onClose}>x</button>
        </div>

        {/* Progress steps */}
        <div className={styles.steps}>
          {[
            { key: "configure", label: "Configure" },
            { key: "erc7715", label: "ERC-7715" },
            { key: "on_chain", label: "On-chain" },
            { key: "done", label: "Done" },
          ].map((s, i) => (
            <div
              key={s.key}
              className={`${styles.step} ${i <= stepIndex ? styles.stepActive : ""} ${step === s.key ? styles.stepCurrent : ""}`}
            >
              <div className={styles.stepDot}>
                {i < stepIndex ? "check" : i + 1}
              </div>
              <span>{s.label}</span>
            </div>
          ))}
        </div>

        {/* Step: Configure */}
        {step === "configure" && (
          <div className={styles.form}>
            <div className={styles.field}>
              <label className={styles.fieldLabel}>Smart Account Address *</label>
              <input
                className={styles.input}
                placeholder="0x... (your MetaMask smart account)"
                value={form.smartAccount}
                onChange={update("smartAccount")}
              />
              <p className={styles.fieldHint}>
                The smart account the agent will execute on behalf of.
                Use your MetaMask Smart Account address.
              </p>
            </div>

            <div className={styles.fieldRow}>
              <div className={styles.field}>
                <label className={styles.fieldLabel}>Daily Limit (ETH) *</label>
                <input
                  className={styles.input}
                  type="number"
                  step="0.001"
                  min="0"
                  value={form.dailyLimitEth}
                  onChange={update("dailyLimitEth")}
                />
              </div>
              <div className={styles.field}>
                <label className={styles.fieldLabel}>Per-Tx Limit (ETH) *</label>
                <input
                  className={styles.input}
                  type="number"
                  step="0.001"
                  min="0"
                  value={form.perTxLimitEth}
                  onChange={update("perTxLimitEth")}
                />
              </div>
            </div>

            <div className={styles.field}>
              <label className={styles.fieldLabel}>
                Allowed Target Contracts
                <span className={styles.optional}>(leave empty = allow all)</span>
              </label>
              <textarea
                className={styles.textarea}
                placeholder={"0xContractAddress1\n0xContractAddress2"}
                value={form.allowedTargets}
                onChange={update("allowedTargets")}
                rows={3}
              />
            </div>

            <div className={styles.field}>
              <label className={styles.fieldLabel}>
                Expiry
                <span className={styles.optional}>(leave empty = no expiry)</span>
              </label>
              <input
                className={styles.input}
                type="datetime-local"
                value={form.expiresAt}
                onChange={update("expiresAt")}
              />
            </div>

            <div className={styles.delegateSection}>
              <div className={styles.delegateHeader}>
                <span className={styles.fieldLabel}>Delegate (Agent Wallet)</span>
                <button
                  className={styles.customToggle}
                  onClick={toggle("useCustomDelegate")}
                  type="button"
                >
                  {form.useCustomDelegate ? "use backend agent" : "use custom"}
                </button>
              </div>

              {form.useCustomDelegate ? (
                <input
                  className={styles.input}
                  placeholder="0x... custom delegate address"
                  value={form.customDelegate}
                  onChange={update("customDelegate")}
                />
              ) : (
                <div className={styles.agentAddr}>
                  {agentAddress ? (
                    <>
                      <span className={styles.dot} />
                      {agentAddress}
                    </>
                  ) : (
                    <span className={styles.loadingAgent}>
                      <span className="spinner" /> loading agent address...
                    </span>
                  )}
                </div>
              )}
            </div>

            {error && <div className={styles.error}>{error}</div>}

            <button className={styles.submitBtn} onClick={handleSubmit}>
              Grant Permissions via MetaMask
            </button>
          </div>
        )}

        {/* Step: ERC-7715 */}
        {step === "erc7715" && (
          <div className={styles.waiting}>
            <div className="spinner" style={{ width: 28, height: 28 }} />
            <h3>Requesting ERC-7715 Permissions</h3>
            <p>
              MetaMask will show a permission grant dialog.
              Approve to give the agent scoped access to your smart account.
            </p>
            <div className={styles.permSummary}>
              <div className={styles.permRow}>
                <span>Daily limit</span>
                <strong>{form.dailyLimitEth} ETH</strong>
              </div>
              <div className={styles.permRow}>
                <span>Per-tx limit</span>
                <strong>{form.perTxLimitEth} ETH</strong>
              </div>
              <div className={styles.permRow}>
                <span>Delegate</span>
                <strong className={styles.mono}>{delegate?.slice(0, 12)}...</strong>
              </div>
            </div>
          </div>
        )}

        {/* Step: On-chain */}
        {step === "on_chain" && (
          <div className={styles.waiting}>
            <div className="spinner" style={{ width: 28, height: 28 }} />
            <h3>Recording Policy On-Chain</h3>
            <p>
              Sending transaction to GuardianPolicy contract.
              Approve in MetaMask and wait for confirmation.
            </p>
          </div>
        )}

        {/* Step: Done */}
        {step === "done" && policyResult && (
          <div className={styles.success}>
            <div className={styles.successIcon}>ok</div>
            <h3>Policy Created</h3>
            <p>The Guardian Agent now has scoped access to your smart account.</p>
            <div className={styles.resultBox}>
              <div className={styles.resultRow}>
                <span>Policy ID</span>
                <code className={styles.resultValue}>
                  {policyResult.policyId?.slice(0, 18)}...
                </code>
              </div>
              <div className={styles.resultRow}>
                <span>Tx Hash</span>
                <a
                  href={`https://sepolia.etherscan.io/tx/${policyResult.txHash}`}
                  target="_blank"
                  rel="noreferrer"
                  className={styles.txLink}
                >
                  {policyResult.txHash?.slice(0, 14)}...
                </a>
              </div>
              <div className={styles.resultRow}>
                <span>Block</span>
                <span>{policyResult.blockNumber}</span>
              </div>
            </div>
            <button className={styles.submitBtn} onClick={onClose}>
              View Dashboard
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
