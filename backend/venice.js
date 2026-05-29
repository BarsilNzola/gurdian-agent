const axios = require("axios");

const VENICE_API_BASE = "https://api.venice.ai/api/v1";

/**
 * Venice AI client
 * Uses Venice's OpenAI-compatible API for private, uncensored reasoning.
 * No data is logged or used for training by Venice.
 */
class VeniceClient {
  constructor(apiKey, model = "llama-3.3-70b") {
    if (!apiKey) throw new Error("VENICE_API_KEY is required");
    this.apiKey = apiKey;
    this.model = model;
    this.headers = {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    };
  }

  /**
   * Ask the Venice AI agent to evaluate a proposed transaction against a policy.
   * Returns { approved: boolean, reason: string, confidence: number }
   */
  async evaluateTransaction({ policy, target, value, callData, context }) {
    const valueEth = (BigInt(value || 0) / BigInt(1e18)).toString();
    const valueFraction = Number(BigInt(value || 0)) / 1e18;
    const dailyLimitEth = Number(BigInt(policy.dailyLimitWei)) / 1e18;
    const perTxLimitEth = Number(BigInt(policy.perTxLimitWei)) / 1e18;
    const remainingEth = Number(BigInt(policy.remainingBudget || policy.dailyLimitWei)) / 1e18;

    const systemPrompt = `You are a security-focused transaction evaluator for a smart account guardian system.

Your job: evaluate whether a proposed blockchain transaction is safe and within the bounds of a user-defined spending policy.

You must respond ONLY with valid JSON in this exact format:
{
  "approved": true or false,
  "reason": "one sentence explanation (max 200 chars)",
  "confidence": 0.0 to 1.0,
  "risk_factors": ["list", "of", "concerns"]
}

Rules for approval:
- Approve if the transaction value is within per-tx limit AND daily remaining budget
- Approve if the target contract is on the allowlist (or allowlist is empty = allow all)
- Reject if the policy is expired or inactive
- Reject if the callData looks suspicious (e.g. approval of unlimited token spending to unknown addresses)
- Reject if the value exceeds the per-tx limit
- Be conservative: when in doubt, reject and explain why

You are privacy-preserving: never include wallet addresses in logs, truncate them.`;

    const userMessage = `Evaluate this transaction:

TARGET CONTRACT: ${target}
VALUE: ${valueFraction} ETH
CALL DATA: ${callData || "0x (no data, pure ETH transfer)"}
CONTEXT: ${context || "Agent-initiated transaction"}

POLICY CONSTRAINTS:
- Daily limit: ${dailyLimitEth} ETH
- Per-transaction limit: ${perTxLimitEth} ETH  
- Remaining today: ${remainingEth} ETH
- Allowed targets: ${policy.allowedTargets?.length > 0 ? policy.allowedTargets.join(", ") : "Any (open policy)"}
- Policy active: ${policy.active}
- Expires: ${policy.expiresAt === "0" || policy.expiresAt === 0 ? "Never" : new Date(Number(policy.expiresAt) * 1000).toISOString()}

Does this transaction meet the policy requirements? Respond in JSON only.`;

    try {
      const response = await axios.post(
        `${VENICE_API_BASE}/chat/completions`,
        {
          model: this.model,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userMessage },
          ],
          max_tokens: 300,
          temperature: 0.1, // Low temperature for deterministic safety evaluation
          venice_parameters: {
            include_venice_system_prompt: false, // Use our system prompt only
          },
        },
        { headers: this.headers, timeout: 15000 }
      );

      const raw = response.data.choices[0]?.message?.content?.trim();
      if (!raw) throw new Error("Empty response from Venice AI");

      // Strip markdown code fences if present
      const cleaned = raw.replace(/^```json\s*/i, "").replace(/```\s*$/, "").trim();
      const parsed = JSON.parse(cleaned);

      return {
        approved: Boolean(parsed.approved),
        reason: String(parsed.reason || "").slice(0, 200),
        confidence: Math.max(0, Math.min(1, Number(parsed.confidence) || 0.5)),
        risk_factors: Array.isArray(parsed.risk_factors) ? parsed.risk_factors : [],
        model: this.model,
        provider: "venice.ai",
      };
    } catch (err) {
      console.error("[Venice] Evaluation error:", err.message);
      // Fail safe: reject on error
      return {
        approved: false,
        reason: `Agent evaluation failed: ${err.message.slice(0, 100)}`,
        confidence: 0,
        risk_factors: ["evaluation_error"],
        model: this.model,
        provider: "venice.ai",
      };
    }
  }

  /**
   * Generate a natural language summary of agent activity for the dashboard.
   */
  async summarizeActivity(executions, policyId) {
    if (!executions || executions.length === 0) {
      return "No activity to summarize.";
    }

    const recent = executions.slice(-10);
    const summary = recent.map((e, i) =>
      `${i + 1}. ${e.success ? "SUCCESS" : "FAILED"} - ${Number(BigInt(e.value || 0)) / 1e18} ETH to ${e.target?.slice(0, 10)}... - "${e.agentReason}"`
    ).join("\n");

    try {
      const response = await axios.post(
        `${VENICE_API_BASE}/chat/completions`,
        {
          model: this.model,
          messages: [
            {
              role: "user",
              content: `Summarize this AI agent's recent transaction activity in 2-3 sentences for a non-technical user. Focus on patterns and any concerns:\n\n${summary}`,
            },
          ],
          max_tokens: 150,
          temperature: 0.4,
          venice_parameters: { include_venice_system_prompt: false },
        },
        { headers: this.headers, timeout: 10000 }
      );

      return response.data.choices[0]?.message?.content?.trim() || "Activity summary unavailable.";
    } catch (err) {
      return "Activity summary unavailable.";
    }
  }
}

module.exports = VeniceClient;
