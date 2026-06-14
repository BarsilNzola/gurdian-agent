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

const CHAIN_ID = parseInt(process.env.CHAIN_ID || "11155111");

// -------------------------------------------------------
// Provider - pass network explicitly to skip auto-detection
// which causes a crash if the RPC is slow to respond
// -------------------------------------------------------

const network = new ethers.Network(
  CHAIN_ID === 11155111 ? "sepolia" : CHAIN_ID === 84532 ? "base-sepolia" : "unknown",
  CHAIN_ID
);

const provider = new ethers.JsonRpcProvider(
  process.env.RPC_URL,
  network,
  { polling: true, pollingInterval: 12000, staticNetwork: network }
);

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
    chainId: CHAIN_ID,
  });
} catch (err) {
  console.error("[Server] Failed to initialize agent:", err.message);
  process.exit(1);
}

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

app.use((req, _res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
  next();
});

// -------------------------------------------------------
// HTTP Server + WebSocket
// -------------------------------------------------------

const server = http.createServer(app);
const wss = new WebSocketServer({ server });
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
    if (client.readyState === 1) client.send(msg);
  }
}

// -------------------------------------------------------
// Routes
// -------------------------------------------------------

app.get("/health", async (_req, res) => {
  const [relayerStatus, chainBlock] = await Promise.allSettled([
    oneshot.healthCheck(),
    provider.getBlockNumber(),
  ]);

  res.json({
    status: "ok",
    agent: {
      address: agent.delegateAddress,
      chainId: CHAIN_ID,
    },
    contracts: {
      GuardianPolicy: addresses.GuardianPolicy,
      MockSmartAccount: addresses.MockSmartAccount,
    },
    relayer: relayerStatus.status === "fulfilled" ? relayerStatus.value : { online: false },
    chain: { blockNumber: chainBlock.status === "fulfilled" ? chainBlock.value : null },
    venice: { model: process.env.VENICE_MODEL || "llama-3.3-70b" },
  });
});

app.get("/agent/address", (_req, res) => {
  res.json({ address: agent.delegateAddress });
});

// -------------------------------------------------------
// Policy routes
// -------------------------------------------------------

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

app.get("/policy/:policyId/executions", async (req, res) => {
  const { policyId } = req.params;
  try {
    const executions = await agent.getExecutions(policyId);
    res.json({ executions });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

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
// On-chain event listeners using getLogs polling
// (avoids eth_getFilterChanges which Alchemy free tier drops)
// -------------------------------------------------------

async function startEventListeners() {
  console.log("[Events] Starting on-chain event listeners...");

  // Retry getting the initial block number - if it fails, start from
  // a recent block using a safe fallback rather than block 0 which would
  // cause getLogs to span millions of blocks and hit Alchemy's 50k limit.
  let lastBlock;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      lastBlock = await provider.getBlockNumber();
      console.log(`[Events] Starting from block ${lastBlock}`);
      break;
    } catch (err) {
      console.warn(`[Events] getBlockNumber attempt ${attempt}/5 failed: ${err.message}`);
      if (attempt < 5) await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
  if (!lastBlock) {
    // Hard fallback: Sepolia block as of mid-2025, far enough back to catch
    // recent deployments but not so far it blows the 50k block range limit.
    lastBlock = 8000000;
    console.warn(`[Events] Could not reach RPC, starting from fallback block ${lastBlock}`);
  }

  const iface = guardianContract.interface;

  const eventTopics = {
    PolicyCreated:      iface.getEvent("PolicyCreated").topicHash,
    PolicyRevoked:      iface.getEvent("PolicyRevoked").topicHash,
    ExecutionAttempted: iface.getEvent("ExecutionAttempted").topicHash,
  };

  async function pollLogs() {
    try {
      const currentBlock = await provider.getBlockNumber();
      if (currentBlock <= lastBlock) return;

      // Cap range to 40k blocks per call to stay under Alchemy's 50k block limit
      const MAX_BLOCK_RANGE = 40000;
      const fromBlock = lastBlock + 1;
      const toBlock = Math.min(currentBlock, fromBlock + MAX_BLOCK_RANGE - 1);

      const logs = await provider.getLogs({
        address: addresses.GuardianPolicy,
        fromBlock,
        toBlock,
      });
      // If we capped the range, update lastBlock to toBlock so next poll continues
      if (toBlock < currentBlock) {
        lastBlock = toBlock;
        return;
      }

      for (const log of logs) {
        try {
          const parsed = iface.parseLog(log);
          if (!parsed) continue;

          if (parsed.name === "PolicyCreated") {
            const { policyId, owner, delegate, dailyLimitWei, expiresAt } = parsed.args;
            console.log(`[Event] PolicyCreated: ${policyId}`);
            broadcast("PolicyCreated", {
              policyId,
              owner,
              delegate,
              dailyLimitWei: dailyLimitWei.toString(),
              expiresAt: expiresAt.toString(),
              txHash: log.transactionHash,
            });
          } else if (parsed.name === "PolicyRevoked") {
            const { policyId, owner } = parsed.args;
            console.log(`[Event] PolicyRevoked: ${policyId}`);
            broadcast("PolicyRevoked", { policyId, owner, txHash: log.transactionHash });
          } else if (parsed.name === "ExecutionAttempted") {
            const { policyId, target, value, success, reason } = parsed.args;
            console.log(`[Event] ExecutionAttempted: policy=${policyId} success=${success}`);
            broadcast("ExecutionAttempted", {
              policyId,
              target,
              value: value.toString(),
              success,
              reason,
              txHash: log.transactionHash,
            });
          }
        } catch {}
      }

      lastBlock = currentBlock;
    } catch (err) {
      // Non-fatal - just log and continue polling
      console.warn("[Events] Poll error:", err.message);
    }
  }

  // Poll every 12 seconds (Sepolia block time)
  setInterval(pollLogs, 12000);
  console.log("[Events] Polling for PolicyCreated, PolicyRevoked, ExecutionAttempted every 12s");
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