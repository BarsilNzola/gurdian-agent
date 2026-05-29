# Guardian Agent

**AI-powered spending delegate for MetaMask Smart Accounts**

Guardian Agent lets you grant a Venice AI-powered agent _scoped, revocable permissions_ over your MetaMask Smart Account. The agent evaluates every transaction for safety and policy compliance before executing it gaslessly via the 1Shot permissionless relayer. All activity is recorded on-chain with AI reasoning.

Built for the MetaMask Smart Accounts Kit x 1Shot API Hackathon.

---

## Architecture

```
User (MetaMask)
  |
  | ERC-7715 wallet_grantPermissions
  v
GuardianPolicy.sol          <- on-chain policy enforcement
  |
  | SpendingPolicy { dailyLimit, perTxLimit, allowedTargets, expiry }
  v
Guardian Agent (backend)
  |
  |-- Venice AI             <- private transaction safety evaluation
  |-- 1Shot Relayer         <- gasless EIP-7710 execution
  |-- ethers.js             <- on-chain state read/write
  v
Smart Account               <- transaction executes
```

### Key integrations

| Layer | Technology | Role |
|---|---|---|
| Permissions | MetaMask Smart Accounts Kit (ERC-7715) | User grants scoped permissions to agent |
| Policy enforcement | `GuardianPolicy.sol` | On-chain spending limits, allowlists, daily budgets |
| AI evaluation | Venice AI (llama-3.3-70b) | Private reasoning on every tx before execution |
| Gas abstraction | 1Shot permissionless relayer | EIP-7710 userOp relay, no pre-funded paymaster |
| Frontend | React + Vite + ethers.js | Dashboard, policy management, live activity feed |

---

## Project structure

```
guardian-agent/
  contracts/
    contracts/
      GuardianPolicy.sol      <- core policy contract (ERC-7715 compatible)
      MockSmartAccount.sol    <- test smart account
    scripts/
      deploy.js               <- deploys both contracts, exports ABIs
    test/
      GuardianPolicy.test.js
    hardhat.config.js

  backend/
    server.js                 <- Express + WebSocket API server
    agent.js                  <- orchestrates Venice + 1Shot + on-chain
    venice.js                 <- Venice AI client
    oneshot.js                <- 1Shot relayer client
    abis/                     <- populated by deploy script
    .env.example

  frontend/
    src/
      pages/Dashboard.jsx     <- main app
      components/
        Header.jsx
        PolicyCard.jsx
        CreatePolicyModal.jsx  <- ERC-7715 permission grant flow
        ExecutePanel.jsx       <- agent execution with Venice dry-run
        ActivityFeed.jsx       <- live tx log with AI reasoning
      hooks/
        useWallet.js
        useWebSocket.js
      lib/
        web3.js               <- ethers helpers, ERC-7715 helpers
        api.js                <- backend API + WebSocket client
```

---

## Quickstart

### Prerequisites

- Node.js 18+
- MetaMask browser extension (with Smart Accounts enabled)
- Venice AI API key — [https://venice.ai/settings/api](https://venice.ai/settings/api)
- Sepolia or Base Sepolia test ETH

### 1. Install dependencies

```bash
npm run setup
```

### 2. Configure environment

```bash
# Edit backend/.env (created automatically by setup)
nano backend/.env
```

Required values:

```env
# Private key of the agent wallet (generates a new wallet for the agent)
# Fund this address with a small amount of Sepolia ETH
AGENT_PRIVATE_KEY=0xYOUR_AGENT_PRIVATE_KEY

# Venice AI key for private transaction evaluation
VENICE_API_KEY=YOUR_VENICE_API_KEY

# Optional - defaults to public Sepolia RPC
SEPOLIA_RPC_URL=https://rpc.sepolia.org

# Set after deploying contracts (deploy script fills this automatically)
GUARDIAN_POLICY_ADDRESS=
MOCK_SMART_ACCOUNT_ADDRESS=
```

### 3. Deploy contracts

**Sepolia testnet:**
```bash
export DEPLOYER_PRIVATE_KEY=0xYOUR_DEPLOYER_KEY
npm run deploy:sepolia
```

**Local Hardhat node (for development):**
```bash
# Terminal 1
npm run node

# Terminal 2
npm run deploy:local
```

The deploy script automatically:
- Deploys `GuardianPolicy` and `MockSmartAccount`
- Writes `deployment.json` with contract addresses
- Exports ABIs to `backend/abis/` and `frontend/src/lib/abis/`
- Updates `addresses.json` used by both backend and frontend

### 4. Start the backend

```bash
npm run backend
```

Output:
```
[Server] Guardian Agent backend running on http://localhost:3001
[Server] WebSocket at ws://localhost:3001
[Server] Agent delegate wallet: 0xABCD...
[Server] GuardianPolicy: 0x1234...
[Events] Listening for PolicyCreated, PolicyRevoked, ExecutionAttempted
```

### 5. Start the frontend

```bash
npm run frontend
```

Open [http://localhost:3000](http://localhost:3000)

---

## Using the app

### Grant agent permissions

1. Connect MetaMask in the dashboard
2. Click **+ new** in the sidebar
3. Configure the spending policy:
   - **Smart Account Address** — your MetaMask Smart Account
   - **Daily Limit** — max ETH the agent can spend per 24h
   - **Per-Tx Limit** — max ETH per single transaction
   - **Allowed Targets** — contract allowlist (empty = allow all)
   - **Expiry** — optional policy expiry date
4. Click **Grant Permissions via MetaMask**
   - MetaMask will show an ERC-7715 permission grant dialog
   - After approval, the policy is recorded on-chain in `GuardianPolicy.sol`

### Execute via agent

1. Select a policy from the sidebar
2. Fill in target address, value, callData, and context
3. Click **Dry-Run (Venice AI)** to see the AI evaluation without submitting
4. Click **Execute** to run the full pipeline:
   - Venice AI evaluates the transaction
   - If approved, 1Shot relayer submits gaslessly
   - `GuardianPolicy.executeWithinPolicy` records the result on-chain with AI reasoning

### Revoke or pause

- **Pause** — temporarily suspends agent execution without deleting the policy
- **Revoke** — permanently deactivates the policy; the agent loses all access

---

## Smart contract

### GuardianPolicy.sol

```solidity
// Create a policy granting an agent delegate scoped access
function createPolicy(
    address smartAccount,
    address delegate,
    uint256 dailyLimitWei,
    uint256 perTxLimitWei,
    address[] calldata allowedTargets,
    uint256 expiresAt
) external returns (bytes32 policyId)

// Agent calls this to execute within policy bounds
function executeWithinPolicy(
    bytes32 policyId,
    address target,
    uint256 value,
    bytes calldata callData,
    string calldata agentReason   // Venice AI reasoning stored on-chain
) external

// Owner controls
function revokePolicy(bytes32 policyId) external
function setPolicyActive(bytes32 policyId, bool active) external
function updateDailyLimit(bytes32 policyId, uint256 newLimit) external
function updateAllowedTargets(bytes32 policyId, address[] calldata targets) external
```

On-chain guards enforced by `executeWithinPolicy`:
- Caller must be the designated `delegate`
- Policy must be active and not expired
- `value` must not exceed `perTxLimitWei`
- `target` must be in `allowedTargets` (if allowlist is non-empty)
- Accumulated `dailySpent` must not exceed `dailyLimitWei` (resets every 24h)

---

## API reference

```
GET  /health                         system status
GET  /agent/address                  agent delegate wallet address
GET  /policies/:ownerAddress         all policies for an owner
GET  /policy/:policyId               single policy details + remaining budget
GET  /policy/:policyId/executions    execution history
GET  /policy/:policyId/summary       Venice AI activity summary
POST /agent/evaluate                 dry-run Venice AI evaluation
POST /agent/execute                  full pipeline execution
GET  /balance/:address               ETH balance
GET  /gas                            current gas prices
```

WebSocket events (ws://localhost:3001):
- `PolicyCreated` — new policy created on-chain
- `PolicyRevoked` — policy revoked
- `ExecutionAttempted` — agent executed (or failed)
- `execution_start` — execution pipeline starting
- `execution_complete` — execution pipeline finished
- `evaluation` — Venice AI evaluation completed

---

## Running tests

```bash
npm test
```

Tests cover policy creation, revocation, all execution guards (delegate check, per-tx limit, daily limit, target allowlist, expiry).

---

## Tech stack

| Component | Stack |
|---|---|
| Smart contracts | Solidity 0.8.24, OpenZeppelin 5, Hardhat 2 |
| Backend | Node.js, Express, ethers.js v6, WebSocket (ws) |
| Frontend | React 18, Vite, ethers.js v6, CSS Modules |
| AI | Venice AI (llama-3.3-70b, OpenAI-compatible API) |
| Relayer | 1Shot permissionless relayer (EIP-7710) |
| Permissions | MetaMask Smart Accounts Kit, ERC-7715 |

---

## License

MIT
