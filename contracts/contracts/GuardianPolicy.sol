// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title GuardianPolicy
/// @notice ERC-7715-compatible spending policy enforcer for Guardian Agent
/// @dev Smart account owners grant scoped permissions to an AI agent delegate.
///      The agent can execute transactions only within the bounds of the granted policy.

interface ISmartAccount {
    function execute(address target, uint256 value, bytes calldata data) external;
    function executeBatch(address[] calldata targets, uint256[] calldata values, bytes[] calldata data) external;
}

struct SpendingPolicy {
    address owner;          // Smart account owner who granted this policy
    address smartAccount;   // The smart account this policy applies to
    address delegate;       // Agent address allowed to execute within policy
    uint256 dailyLimitWei;  // Max ETH (in wei) the agent can spend per day
    uint256 perTxLimitWei;  // Max ETH per single transaction
    address[] allowedTargets; // Contract addresses agent is allowed to call
    uint256 expiresAt;      // Unix timestamp when policy expires (0 = no expiry)
    bool active;            // Can be toggled off without deleting
    uint256 createdAt;
}

struct PolicyExecution {
    bytes32 policyId;
    address target;
    uint256 value;
    bytes callData;
    uint256 executedAt;
    bool success;
    string agentReason;    // Venice AI reasoning stored on-chain (truncated)
}

contract GuardianPolicy is ReentrancyGuard {
    using ECDSA for bytes32;
    using MessageHashUtils for bytes32;

    // -------------------------
    // State
    // -------------------------

    mapping(bytes32 => SpendingPolicy) public policies;
    mapping(bytes32 => uint256) public dailySpent;       // policyId => spent today (wei)
    mapping(bytes32 => uint256) public dailySpentReset;  // policyId => last reset timestamp
    mapping(bytes32 => PolicyExecution[]) public executions;
    mapping(address => bytes32[]) public ownerPolicies;  // owner => policyId[]
    mapping(address => bytes32[]) public delegatePolicies; // delegate => policyId[]

    uint256 public policyCount;

    // -------------------------
    // Events
    // -------------------------

    event PolicyCreated(
        bytes32 indexed policyId,
        address indexed owner,
        address indexed delegate,
        uint256 dailyLimitWei,
        uint256 expiresAt
    );

    event PolicyRevoked(bytes32 indexed policyId, address indexed owner);
    event PolicyPaused(bytes32 indexed policyId, bool paused);

    event ExecutionAttempted(
        bytes32 indexed policyId,
        address indexed target,
        uint256 value,
        bool success,
        string reason
    );

    event DailyLimitUpdated(bytes32 indexed policyId, uint256 newLimit);
    event AllowedTargetsUpdated(bytes32 indexed policyId, address[] newTargets);

    // -------------------------
    // Errors
    // -------------------------

    error PolicyNotFound(bytes32 policyId);
    error PolicyInactive(bytes32 policyId);
    error PolicyExpired(bytes32 policyId);
    error NotDelegate(bytes32 policyId, address caller);
    error NotOwner(bytes32 policyId, address caller);
    error DailyLimitExceeded(bytes32 policyId, uint256 attempted, uint256 remaining);
    error PerTxLimitExceeded(bytes32 policyId, uint256 attempted, uint256 limit);
    error TargetNotAllowed(bytes32 policyId, address target);
    error InvalidPolicy();

    // -------------------------
    // Policy Management
    // -------------------------

    /// @notice Create a new spending policy granting an agent delegate scoped access
    function createPolicy(
        address smartAccount,
        address delegate,
        uint256 dailyLimitWei,
        uint256 perTxLimitWei,
        address[] calldata allowedTargets,
        uint256 expiresAt
    ) external returns (bytes32 policyId) {
        if (delegate == address(0) || smartAccount == address(0)) revert InvalidPolicy();
        if (perTxLimitWei > dailyLimitWei) revert InvalidPolicy();

        policyId = keccak256(
            abi.encodePacked(
                msg.sender,
                smartAccount,
                delegate,
                block.timestamp,
                policyCount++
            )
        );

        policies[policyId] = SpendingPolicy({
            owner: msg.sender,
            smartAccount: smartAccount,
            delegate: delegate,
            dailyLimitWei: dailyLimitWei,
            perTxLimitWei: perTxLimitWei,
            allowedTargets: allowedTargets,
            expiresAt: expiresAt,
            active: true,
            createdAt: block.timestamp
        });

        ownerPolicies[msg.sender].push(policyId);
        delegatePolicies[delegate].push(policyId);

        emit PolicyCreated(policyId, msg.sender, delegate, dailyLimitWei, expiresAt);
    }

    /// @notice Permanently revoke a policy
    function revokePolicy(bytes32 policyId) external {
        SpendingPolicy storage policy = _requirePolicy(policyId);
        if (policy.owner != msg.sender) revert NotOwner(policyId, msg.sender);
        policy.active = false;
        emit PolicyRevoked(policyId, msg.sender);
    }

    /// @notice Pause or unpause a policy without deleting it
    function setPolicyActive(bytes32 policyId, bool active) external {
        SpendingPolicy storage policy = _requirePolicy(policyId);
        if (policy.owner != msg.sender) revert NotOwner(policyId, msg.sender);
        policy.active = active;
        emit PolicyPaused(policyId, !active);
    }

    /// @notice Update daily spending limit
    function updateDailyLimit(bytes32 policyId, uint256 newDailyLimitWei) external {
        SpendingPolicy storage policy = _requirePolicy(policyId);
        if (policy.owner != msg.sender) revert NotOwner(policyId, msg.sender);
        policy.dailyLimitWei = newDailyLimitWei;
        emit DailyLimitUpdated(policyId, newDailyLimitWei);
    }

    /// @notice Update the allowlist of contracts the agent can call
    function updateAllowedTargets(bytes32 policyId, address[] calldata newTargets) external {
        SpendingPolicy storage policy = _requirePolicy(policyId);
        if (policy.owner != msg.sender) revert NotOwner(policyId, msg.sender);
        policy.allowedTargets = newTargets;
        emit AllowedTargetsUpdated(policyId, newTargets);
    }

    // -------------------------
    // Agent Execution
    // -------------------------

    /// @notice Called by the agent (delegate) to execute a transaction within policy bounds
    /// @param policyId The policy authorizing this execution
    /// @param target Contract to call
    /// @param value ETH value in wei
    /// @param callData ABI-encoded call data
    /// @param agentReason Short explanation from Venice AI (max 256 chars, stored on-chain)
    function executeWithinPolicy(
        bytes32 policyId,
        address target,
        uint256 value,
        bytes calldata callData,
        string calldata agentReason
    ) external nonReentrant {
        SpendingPolicy storage policy = policies[policyId];

        // Validate policy state
        if (policy.owner == address(0)) revert PolicyNotFound(policyId);
        if (!policy.active) revert PolicyInactive(policyId);
        if (policy.expiresAt != 0 && block.timestamp > policy.expiresAt) revert PolicyExpired(policyId);
        if (policy.delegate != msg.sender) revert NotDelegate(policyId, msg.sender);

        // Validate target allowlist (empty allowedTargets = allow all)
        if (policy.allowedTargets.length > 0) {
            bool allowed = false;
            for (uint256 i = 0; i < policy.allowedTargets.length; i++) {
                if (policy.allowedTargets[i] == target) {
                    allowed = true;
                    break;
                }
            }
            if (!allowed) revert TargetNotAllowed(policyId, target);
        }

        // Validate per-tx limit
        if (value > policy.perTxLimitWei) revert PerTxLimitExceeded(policyId, value, policy.perTxLimitWei);

        // Reset daily counter if 24h passed
        if (block.timestamp >= dailySpentReset[policyId] + 1 days) {
            dailySpent[policyId] = 0;
            dailySpentReset[policyId] = block.timestamp;
        }

        // Validate daily limit
        uint256 projected = dailySpent[policyId] + value;
        if (projected > policy.dailyLimitWei) {
            revert DailyLimitExceeded(policyId, value, policy.dailyLimitWei - dailySpent[policyId]);
        }

        // Execute via the smart account
        dailySpent[policyId] = projected;

        bool success;
        try ISmartAccount(policy.smartAccount).execute(target, value, callData) {
            success = true;
        } catch {
            // Revert daily spent on failure
            dailySpent[policyId] -= value;
            success = false;
        }

        // Truncate reason to 256 chars for gas efficiency
        string memory truncatedReason = bytes(agentReason).length > 256
            ? _truncate(agentReason, 256)
            : agentReason;

        executions[policyId].push(PolicyExecution({
            policyId: policyId,
            target: target,
            value: value,
            callData: callData,
            executedAt: block.timestamp,
            success: success,
            agentReason: truncatedReason
        }));

        emit ExecutionAttempted(policyId, target, value, success, truncatedReason);
    }

    // -------------------------
    // View Functions
    // -------------------------

    function getPolicy(bytes32 policyId) external view returns (SpendingPolicy memory) {
        return policies[policyId];
    }

    function getOwnerPolicies(address owner) external view returns (bytes32[] memory) {
        return ownerPolicies[owner];
    }

    function getDelegatePolicies(address delegate) external view returns (bytes32[] memory) {
        return delegatePolicies[delegate];
    }

    function getExecutions(bytes32 policyId) external view returns (PolicyExecution[] memory) {
        return executions[policyId];
    }

    function getRemainingDailyBudget(bytes32 policyId) external view returns (uint256) {
        SpendingPolicy storage policy = policies[policyId];
        if (block.timestamp >= dailySpentReset[policyId] + 1 days) {
            return policy.dailyLimitWei;
        }
        uint256 spent = dailySpent[policyId];
        return spent >= policy.dailyLimitWei ? 0 : policy.dailyLimitWei - spent;
    }

    function isPolicyValid(bytes32 policyId) external view returns (bool) {
        SpendingPolicy storage policy = policies[policyId];
        return policy.owner != address(0)
            && policy.active
            && (policy.expiresAt == 0 || block.timestamp <= policy.expiresAt);
    }

    // -------------------------
    // Internals
    // -------------------------

    function _requirePolicy(bytes32 policyId) internal view returns (SpendingPolicy storage) {
        SpendingPolicy storage policy = policies[policyId];
        if (policy.owner == address(0)) revert PolicyNotFound(policyId);
        return policy;
    }

    function _truncate(string memory s, uint256 maxLen) internal pure returns (string memory) {
        bytes memory b = bytes(s);
        bytes memory result = new bytes(maxLen);
        for (uint256 i = 0; i < maxLen; i++) result[i] = b[i];
        return string(result);
    }
}
