const { ethers } = require("ethers");
const VeniceClient = require("./venice");
const OneShotClient = require("./oneshot");
const GuardianPolicyABI = require("./abis/GuardianPolicy.json");
const addresses = require("./abis/addresses.json");

/**
 * GuardianAgent
 *
 * The core agent logic. Given a pending transaction request:
 * 1. Loads the governing SpendingPolicy from on-chain
 * 2. Asks Venice AI to evaluate safety / policy compliance
 * 3. If approved, submits via 1Shot permissionless relayer
 * 4. Calls executeWithinPolicy on the GuardianPolicy contract to record on-chain
 *
 * The agent wallet is the `delegate` address stored in each policy.
 */
class GuardianAgent {
  constructor({ rpcUrl, agentPrivateKey, veniceApiKey, veniceModel, oneShotUrl, chainId }) {
    this.chainId = Number(chainId);
    const network = new ethers.Network(
      this.chainId === 11155111 ? "sepolia" : this.chainId === 84532 ? "base-sepolia" : "unknown",
      this.chainId
    );
    this.provider = new ethers.JsonRpcProvider(rpcUrl, network, {
      polling: true,
      pollingInterval: 12000,
      staticNetwork: network,
    });
    this.agentWallet = new ethers.Wallet(agentPrivateKey, this.provider);

    this.venice = new VeniceClient(veniceApiKey, veniceModel || "llama-3.3-70b");
    this.oneshot = new OneShotClient(oneShotUrl);

    this.contract = new ethers.Contract(
      addresses.GuardianPolicy,
      GuardianPolicyABI,
      this.agentWallet
    );

    console.log(`[Agent] Initialized. Delegate wallet: ${this.agentWallet.address}`);
    console.log(`[Agent] GuardianPolicy contract: ${addresses.GuardianPolicy}`);
    console.log(`[Agent] Chain ID: ${this.chainId}`);
  }

  get delegateAddress() {
    return this.agentWallet.address;
  }

  /**
   * Process a transaction request through the full pipeline:
   * load policy -> Venice evaluation -> 1Shot relay -> on-chain recording
   */
  async processTransaction({ policyId, target, value, callData, context }) {
    const log = [];
    const timestamp = Date.now();

    try {
      // Step 1: Load policy from chain
      log.push({ step: "load_policy", status: "start" });
      const policy = await this._loadPolicy(policyId);
      if (!policy) {
        return this._result(false, "Policy not found on chain", log, timestamp);
      }
      if (!policy.active) {
        return this._result(false, "Policy is inactive", log, timestamp);
      }
      if (policy.expiresAt !== 0n && BigInt(Math.floor(Date.now() / 1000)) > policy.expiresAt) {
        return this._result(false, "Policy has expired", log, timestamp);
      }
      log.push({ step: "load_policy", status: "ok", policyOwner: policy.owner });

      // Step 2: Get remaining budget
      const remainingBudget = await this.contract.getRemainingDailyBudget(policyId);
      const policyForEval = {
        dailyLimitWei: policy.dailyLimitWei.toString(),
        perTxLimitWei: policy.perTxLimitWei.toString(),
        remainingBudget: remainingBudget.toString(),
        allowedTargets: policy.allowedTargets,
        active: policy.active,
        expiresAt: policy.expiresAt.toString(),
      };

      // Step 3: Venice AI safety evaluation
      log.push({ step: "venice_eval", status: "start" });
      const evaluation = await this.venice.evaluateTransaction({
        policy: policyForEval,
        target,
        value: value?.toString() || "0",
        callData,
        context,
      });
      log.push({ step: "venice_eval", status: "ok", evaluation });

      if (!evaluation.approved) {
        return this._result(false, evaluation.reason, log, timestamp, {
          evaluation,
          rejectedBy: "venice_ai",
        });
      }

      // Step 4: Submit via 1Shot permissionless relayer (gasless)
      log.push({ step: "oneshot_relay", status: "start" });
      const relay = await this.oneshot.relayTransaction({
        smartAccount: policy.smartAccount,
        target,
        value: value?.toString() || "0",
        callData: callData || "0x",
        chainId: this.chainId,
        policy: policyForEval,
      });
      log.push({ step: "oneshot_relay", status: relay.success ? "ok" : "failed", relay });

      if (!relay.success) {
        // Fall back to direct execution if relayer fails
        console.warn("[Agent] 1Shot relay failed, falling back to direct execution");
        log.push({ step: "direct_fallback", status: "start" });
      }

      // Step 5: Record execution on-chain via GuardianPolicy contract
      log.push({ step: "on_chain_record", status: "start" });
      const reason = evaluation.reason.slice(0, 200);

      const tx = await this.contract.executeWithinPolicy(
        policyId,
        target,
        value || 0,
        callData || "0x",
        reason,
        { gasLimit: 500000 }
      );
      const receipt = await tx.wait();
      log.push({
        step: "on_chain_record",
        status: "ok",
        txHash: receipt.hash,
        blockNumber: receipt.blockNumber,
      });

      return this._result(true, evaluation.reason, log, timestamp, {
        evaluation,
        relay,
        txHash: relay.txHash || receipt.hash,
        blockNumber: receipt.blockNumber,
        gasUsed: receipt.gasUsed?.toString(),
      });
    } catch (err) {
      console.error("[Agent] processTransaction error:", err);
      log.push({ step: "error", message: err.message });
      return this._result(false, `Agent error: ${err.message}`, log, timestamp);
    }
  }

  /**
   * Load and validate policy from on-chain state
   */
  async _loadPolicy(policyId) {
    try {
      const policy = await this.contract.getPolicy(policyId);
      if (policy.owner === ethers.ZeroAddress) return null;
      return policy;
    } catch (err) {
      console.error("[Agent] Failed to load policy:", err.message);
      return null;
    }
  }

  /**
   * Get all executions for a policy
   */
  async getExecutions(policyId) {
    try {
      const execs = await this.contract.getExecutions(policyId);
      return execs.map((e) => ({
        policyId: e.policyId,
        target: e.target,
        value: e.value.toString(),
        callData: e.callData,
        executedAt: Number(e.executedAt),
        success: e.success,
        agentReason: e.agentReason,
      }));
    } catch (err) {
      console.error("[Agent] getExecutions error:", err.message);
      return [];
    }
  }

  /**
   * Get all policies owned by an address
   */
  async getPoliciesForOwner(ownerAddress) {
    try {
      const policyIds = await this.contract.getOwnerPolicies(ownerAddress);
      const policies = await Promise.all(
        policyIds.map(async (id) => {
          try {
            const p = await this.contract.getPolicy(id);
            const remaining = await this.contract.getRemainingDailyBudget(id);
            return {
              policyId: id,
              owner: p.owner,
              smartAccount: p.smartAccount,
              delegate: p.delegate,
              dailyLimitWei: p.dailyLimitWei.toString(),
              perTxLimitWei: p.perTxLimitWei.toString(),
              allowedTargets: p.allowedTargets,
              expiresAt: p.expiresAt.toString(),
              active: p.active,
              createdAt: Number(p.createdAt),
              remainingBudget: remaining.toString(),
            };
          } catch {
            return null;
          }
        })
      );
      return policies.filter(Boolean);
    } catch (err) {
      console.error("[Agent] getPoliciesForOwner error:", err.message);
      return [];
    }
  }

  /**
   * Get Venice AI activity summary
   */
  async getActivitySummary(policyId) {
    const executions = await this.getExecutions(policyId);
    return this.venice.summarizeActivity(executions, policyId);
  }

  _result(success, message, log, timestamp, extra = {}) {
    return {
      success,
      message,
      log,
      duration: Date.now() - timestamp,
      ...extra,
    };
  }
}

module.exports = GuardianAgent;