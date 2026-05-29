import { useState } from "react";
import { api } from "../lib/api";
import { formatAddress, formatEth } from "../lib/web3";
import styles from "./ExecutePanel.module.css";

export function ExecutePanel({ policy }) {
  const [form, setForm] = useState({
    target: "",
    valueEth: "0",
    callData: "0x",
    context: "",
  });

  const [evaluation, setEvaluation] = useState(null);
  const [executing, setExecuting] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  const update = (key) => (e) => {
    setForm((f) => ({ ...f, [key]: e.target.value }));
    setEvaluation(null);
    setResult(null);
    setError(null);
  };

  const valueWei = Math.floor(parseFloat(form.valueEth || 0) * 1e18).toString();

  const handleEvaluate = async () => {
    if (!form.target) return setError("Target address is required");
    setEvaluating(true);
    setError(null);
    setResult(null);
    try {
      const res = await api.evaluate({
        policyId: policy.policyId,
        target: form.target,
        value: valueWei,
        callData: form.callData,
        context: form.context,
      });
      setEvaluation(res.evaluation);
    } catch (err) {
      setError(err.message);
    } finally {
      setEvaluating(false);
    }
  };

  const handleExecute = async () => {
    if (!form.target) return setError("Target address is required");
    setExecuting(true);
    setError(null);
    try {
      const res = await api.execute({
        policyId: policy.policyId,
        target: form.target,
        value: valueWei,
        callData: form.callData,
        context: form.context || "Manual execution via Guardian dashboard",
      });
      setResult(res);
      setEvaluation(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setExecuting(false);
    }
  };

  return (
    <div className={styles.panel}>
      <div className={styles.panelHeader}>
        <h3 className={styles.panelTitle}>Execute via Agent</h3>
        <div className={styles.policyRef}>
          policy: <code>{policy.policyId.slice(0, 12)}...</code>
        </div>
      </div>

      <div className={styles.budget}>
        <div className={styles.budgetItem}>
          <span className={styles.label}>remaining today</span>
          <span className={styles.budgetVal}>{formatEth(policy.remainingBudget)} ETH</span>
        </div>
        <div className={styles.budgetItem}>
          <span className={styles.label}>per-tx limit</span>
          <span className={styles.budgetVal}>{formatEth(policy.perTxLimitWei)} ETH</span>
        </div>
        <div className={styles.budgetItem}>
          <span className={styles.label}>status</span>
          <span className={policy.active ? styles.active : styles.inactive}>
            {policy.active ? "active" : "paused"}
          </span>
        </div>
      </div>

      <div className={styles.form}>
        <div className={styles.field}>
          <label className={styles.label}>Target Contract *</label>
          <input
            className={styles.input}
            placeholder="0x... contract address"
            value={form.target}
            onChange={update("target")}
          />
        </div>

        <div className={styles.fieldRow}>
          <div className={styles.field}>
            <label className={styles.label}>Value (ETH)</label>
            <input
              className={styles.input}
              type="number"
              step="0.001"
              min="0"
              value={form.valueEth}
              onChange={update("valueEth")}
            />
          </div>
          <div className={styles.field}>
            <label className={styles.label}>Call Data (hex)</label>
            <input
              className={styles.input}
              placeholder="0x"
              value={form.callData}
              onChange={update("callData")}
            />
          </div>
        </div>

        <div className={styles.field}>
          <label className={styles.label}>Context (for Venice AI)</label>
          <input
            className={styles.input}
            placeholder="e.g. pay for gas on protocol X"
            value={form.context}
            onChange={update("context")}
          />
        </div>
      </div>

      {error && <div className={styles.error}>{error}</div>}

      {/* Venice AI evaluation result */}
      {evaluation && (
        <div className={`${styles.evalBox} ${evaluation.approved ? styles.evalApproved : styles.evalRejected}`}>
          <div className={styles.evalHeader}>
            <span className={styles.evalLabel}>Venice AI evaluation</span>
            <span className={`${styles.evalVerdict} ${evaluation.approved ? styles.verdictApproved : styles.verdictRejected}`}>
              {evaluation.approved ? "APPROVED" : "REJECTED"}
            </span>
          </div>
          <p className={styles.evalReason}>{evaluation.reason}</p>
          <div className={styles.evalMeta}>
            <span>confidence: {(evaluation.confidence * 100).toFixed(0)}%</span>
            <span>model: {evaluation.model}</span>
            <span>via: {evaluation.provider}</span>
          </div>
          {evaluation.risk_factors?.length > 0 && (
            <div className={styles.riskFactors}>
              {evaluation.risk_factors.map((r) => (
                <span key={r} className={styles.riskTag}>{r}</span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Execution result */}
      {result && (
        <div className={`${styles.resultBox} ${result.success ? styles.resultSuccess : styles.resultFailed}`}>
          <div className={styles.resultHeader}>
            <span>{result.success ? "Execution successful" : "Execution failed"}</span>
            <span className={styles.duration}>{result.duration}ms</span>
          </div>
          <p className={styles.resultMsg}>{result.message}</p>
          {result.txHash && (
            <a
              href={`https://sepolia.etherscan.io/tx/${result.txHash}`}
              target="_blank"
              rel="noreferrer"
              className={styles.txLink}
            >
              view tx: {result.txHash.slice(0, 20)}...
            </a>
          )}
          {result.relay && (
            <div className={styles.relayInfo}>
              <span>via 1Shot relayer</span>
              {result.relay.userOpHash && (
                <code className={styles.opHash}>{result.relay.userOpHash.slice(0, 14)}...</code>
              )}
            </div>
          )}
        </div>
      )}

      <div className={styles.actions}>
        <button
          className={styles.evalBtn}
          onClick={handleEvaluate}
          disabled={evaluating || executing || !policy.active}
        >
          {evaluating ? <span className="spinner" /> : null}
          {evaluating ? "asking Venice AI..." : "Dry-Run (Venice AI)"}
        </button>
        <button
          className={styles.executeBtn}
          onClick={handleExecute}
          disabled={executing || evaluating || !policy.active}
        >
          {executing ? <span className="spinner" /> : null}
          {executing ? "executing via 1Shot..." : "Execute"}
        </button>
      </div>

      <p className={styles.note}>
        Execute submits through Venice AI evaluation then the 1Shot permissionless relayer.
        All executions are recorded on-chain with AI reasoning.
      </p>
    </div>
  );
}
