// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/Ownable.sol";

/// @title MockSmartAccount
/// @notice A minimal ERC-4337-style smart account for testing the GuardianPolicy
/// @dev In production, replace with MetaMask Smart Accounts Kit integration

contract MockSmartAccount is Ownable {
    event Executed(address indexed target, uint256 value, bytes data, bool success);
    event BatchExecuted(uint256 count);

    error ExecutionFailed(address target, uint256 value);

    constructor(address _owner) Ownable(_owner) {}

    /// @notice Execute a single call — callable by the owner or an authorized policy enforcer
    function execute(address target, uint256 value, bytes calldata data) external {
        (bool success, ) = target.call{value: value}(data);
        if (!success) revert ExecutionFailed(target, value);
        emit Executed(target, value, data, success);
    }

    /// @notice Execute a batch of calls atomically
    function executeBatch(
        address[] calldata targets,
        uint256[] calldata values,
        bytes[] calldata data
    ) external onlyOwner {
        require(targets.length == values.length && values.length == data.length, "length mismatch");
        for (uint256 i = 0; i < targets.length; i++) {
            (bool success, ) = targets[i].call{value: values[i]}(data[i]);
            if (!success) revert ExecutionFailed(targets[i], values[i]);
            emit Executed(targets[i], values[i], data[i], success);
        }
        emit BatchExecuted(targets.length);
    }

    receive() external payable {}
    fallback() external payable {}
}
