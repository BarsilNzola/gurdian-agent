require("dotenv").config();

const express = require("express");
const cors = require("cors");
const http = require("http");
const { WebSocketServer } = require("ws");
const { ethers } = require("ethers");
const GuardianAgent = require("./agent");
const VeniceClient = require("./venice");
const OneShotClient = require("./oneshot");
const GuardianPolicyABI = require("./abis/GuardianPolicy.json");
const addresses = require("./abis/addresses.json");

// -------------------------------------------------------
// Validate required env vars
// -------------------------------------------------------

const required = ["RPC_URL", "AGENT_PRIVATE_KEY", "VENICE_API_KEY"];
const missing = required.filter((k) => !process.env[k]);
if (missing.length > 0) {
  console.error(`[Server] Missing required env vars: ${missing.join(", ")}`);
  console.error(`[Server] Copy .env.example to .env and fill in values`);
  process.exit(1);
}

// -------------------------------------------------------
// Initialize services
// -------------------------------------------------------

let agent;
try {
  agent = new GuardianAgent({
    rpcUrl: process.env.RPC_URL,
    agentPrivateKey: process.env.AGENT_PRIVATE_KEY,
    veniceApiKey: process.env.VENICE_API_KEY,
    veniceModel: process.env.VENICE_MODEL || "llama-3.3-70b",
    oneShotUrl: process.env.ONESHOT_RELAYER_URL || "https://api.1shot.xyz",
    chainId: process.env.CHAIN_ID || 11155111,
  });
} catch (err) {
  console.error("[Server] Failed to initialize agent:", err.message);
  process.exit(1);
}

const provider = new ethers.JsonRpcProvider(process.env.RPC_URL);
const venice = new VeniceClient(process.env.VENICE_API_KEY, process.env.VENICE_MODEL);
const oneshot = new OneShotClient(process.env.ONESHOT_RELAYER_URL || "https://api.1shot.xyz");

const guardianContract = new ethers.Contract(
  addresses.GuardianPolicy,
  GuardianPolicyABI,
  provider
);

// -------------------------------------------------------
// Express app
// -------------------------------------------------------

const app = express();
app.use(cors({ origin: "*" }));
app.use(express.json());

// Request logger
app.use((req, _res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
  next();
});

// -------------------------------------------------------
// HTTP Server + WebSocket
// -------------------------------------------------------

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// Track connected WebSocket clients
const clients = new Set();

wss.on("connection", (ws) => {
  clients.add(ws);
  console.log(`[WS] Client connected. Total: ${clients.size}`);
  ws.on("close", () => {
    clients.delete(ws);
    console.log(`[WS] Client disconnected. Total: ${clients.size}`);
  });
});

function broadcast(eventType, data) {
  const msg = JSON.stringify({ type: eventType, data, timestamp: Date.now() });
  for (const client of clients) {
    if (client.readyState === 1) {
      client.send(msg);
    }
  }
}

// -------------------------------------------------------
// Routes
// -------------------------------------------------------

// Health check
app.get("/health", async (_req, res) => {
  const [relayerStatus, chainBlock] = await Promise.all([
    oneshot.healthCheck(),
    provider.getBlockNumber().catch(() => null),
  ]);

  res.json({
    status: "ok",
    agent: {
      address: agent.delegateAddress,
      chainId: process.env.CHAIN_ID,
    },
    contracts: {
      GuardianPolicy: addresses.GuardianPolicy,
      MockSmartAccount: addresses.MockSmartAccount,
    },
    relayer: relayerStatus,
    chain: { blockNumber: chainBlock },
    venice: { model: process.env.VENICE_MODEL || "llama-3.3-70b" },
  });
});

// Get agent delegate address (frontend needs this to set as delegate in policies)
app.get("/agent/address", (_req, res) => {
  res.json({ address: agent.delegateAddress });
});

// -------------------------------------------------------
// Policy routes
// -------------------------------------------------------

// Get all policies for an owner address
app.get("/policies/:ownerAddress", async (req, res) => {
  const { ownerAddress } = req.params;

  if (!ethers.isAddress(ownerAddress)) {
    return res.status(400).json({ error: "Invalid address" });
  }

  try {
    const policies = await agent.getPoliciesForOwner(ownerAddress);
    res.json({ policies });
  } catch (err) {
    console.error("[Route] getPolicies error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// Get single policy details
app.get("/policy/:policyId", async (req, res) => {
  const { policyId } = req.params;

  try {
    const policy = await guardianContract.getPolicy(policyId);
    const remaining = await guardianContract.getRemainingDailyBudget(policyId);
    const valid = await guardianContract.isPolicyValid(policyId);

    res.json({
      policyId,
      owner: policy.owner,
      smartAccount: policy.smartAccount,
      delegate: policy.delegate,
      dailyLimitWei: policy.dailyLimitWei.toString(),
      perTxLimitWei: policy.perTxLimitWei.toString(),
      allowedTargets: policy.allowedTargets,
      expiresAt: policy.expiresAt.toString(),
      active: policy.active,
      createdAt: Number(policy.createdAt),
      remainingBudget: remaining.toString(),
      isValid: valid,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get executions for a policy
app.get("/policy/:policyId/executions", async (req, res) => {
  const { policyId } = req.params;

  try {
    const executions = await agent.getExecutions(policyId);
    res.json({ executions });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get Venice AI activity summary for a policy
app.get("/policy/:policyId/summary", async (req, res) => {
  const { policyId } = req.params;

  try {
    const summary = await agent.getActivitySummary(policyId);
    res.json({ summary });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------
// Agent execution routes
// -------------------------------------------------------

/**
 * POST /agent/evaluate
 * Dry-run: ask Venice AI to evaluate a transaction without submitting it.
 * Useful for the frontend to show the user what the agent thinks before granting permissions.
 */
app.post("/agent/evaluate", async (req, res) => {
  const { policyId, target, value, callData, context } = req.body;

  if (!policyId || !target) {
    return res.status(400).json({ error: "policyId and target are required" });
  }

  if (!ethers.isAddress(target)) {
    return res.status(400).json({ error: "Invalid target address" });
  }

  try {
    const policy = await guardianContract.getPolicy(policyId);
    const remaining = await guardianContract.getRemainingDailyBudget(policyId);

    const evaluation = await venice.evaluateTransaction({
      policy: {
        dailyLimitWei: policy.dailyLimitWei.toString(),
        perTxLimitWei: policy.perTxLimitWei.toString(),
        remainingBudget: remaining.toString(),
        allowedTargets: policy.allowedTargets,
        active: policy.active,
        expiresAt: policy.expiresAt.toString(),
      },
      target,
      value: value || "0",
      callData,
      context,
    });

    broadcast("evaluation", { policyId, target, value, evaluation });
    res.json({ evaluation });
  } catch (err) {
    console.error("[Route] evaluate error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /agent/execute
 * Full pipeline: Venice AI evaluation + 1Shot relay + on-chain recording.
 * The agent wallet must be the delegate set in the policy.
 */
app.post("/agent/execute", async (req, res) => {
  const { policyId, target, value, callData, context } = req.body;

  if (!policyId || !target) {
    return res.status(400).json({ error: "policyId and target are required" });
  }

  if (!ethers.isAddress(target)) {
    return res.status(400).json({ error: "Invalid target address" });
  }

  broadcast("execution_start", { policyId, target, value, context });

  try {
    const result = await agent.processTransaction({
      policyId,
      target,
      value: value || "0",
      callData: callData || "0x",
      context: context || "Manual agent execution via API",
    });

    broadcast("execution_complete", { policyId, target, result });
    res.json(result);
  } catch (err) {
    console.error("[Route] execute error:", err.message);
    broadcast("execution_error", { policyId, error: err.message });
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------
// Chain state routes
// -------------------------------------------------------

// Get ETH balance of any address
app.get("/balance/:address", async (req, res) => {
  const { address } = req.params;

  if (!ethers.isAddress(address)) {
    return res.status(400).json({ error: "Invalid address" });
  }

  try {
    const balance = await provider.getBalance(address);
    res.json({
      address,
      balanceWei: balance.toString(),
      balanceEth: ethers.formatEther(balance),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get current gas prices
app.get("/gas", async (_req, res) => {
  try {
    const feeData = await provider.getFeeData();
    res.json({
      gasPrice: feeData.gasPrice?.toString(),
      maxFeePerGas: feeData.maxFeePerGas?.toString(),
      maxPriorityFeePerGas: feeData.maxPriorityFeePerGas?.toString(),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -------------------------------------------------------
// Listen for on-chain events and broadcast to WS clients
// -------------------------------------------------------

async function startEventListeners() {
  console.log("[Events] Starting on-chain event listeners...");

  guardianContract.on("PolicyCreated", (policyId, owner, delegate, dailyLimit, expiresAt, event) => {
    console.log(`[Event] PolicyCreated: ${policyId}`);
    broadcast("PolicyCreated", {
      policyId,
      owner,
      delegate,
      dailyLimitWei: dailyLimit.toString(),
      expiresAt: expiresAt.toString(),
      txHash: event.log?.transactionHash,
    });
  });

  guardianContract.on("PolicyRevoked", (policyId, owner, event) => {
    console.log(`[Event] PolicyRevoked: ${policyId}`);
    broadcast("PolicyRevoked", {
      policyId,
      owner,
      txHash: event.log?.transactionHash,
    });
  });

  guardianContract.on("ExecutionAttempted", (policyId, target, value, success, reason, event) => {
    console.log(`[Event] ExecutionAttempted: policy=${policyId} success=${success}`);
    broadcast("ExecutionAttempted", {
      policyId,
      target,
      value: value.toString(),
      success,
      reason,
      txHash: event.log?.transactionHash,
    });
  });

  console.log("[Events] Listening for PolicyCreated, PolicyRevoked, ExecutionAttempted");
}

// -------------------------------------------------------
// Start server
// -------------------------------------------------------

const PORT = process.env.PORT || 3001;

server.listen(PORT, async () => {
  console.log(`\n[Server] Guardian Agent backend running on http://localhost:${PORT}`);
  console.log(`[Server] WebSocket at ws://localhost:${PORT}`);
  console.log(`[Server] Agent delegate wallet: ${agent.delegateAddress}`);
  console.log(`[Server] GuardianPolicy: ${addresses.GuardianPolicy}`);

  try {
    await startEventListeners();
  } catch (err) {
    console.warn("[Server] Event listener warning:", err.message);
  }
});

module.exports = { app, server };
