const axios = require("axios");

/**
 * 1Shot API client
 * Permissionless relayer for EIP-7710 smart accounts.
 * No signup, no tier management, no pre-funded paymasters.
 * Docs: https://1shotapi.com/docs
 */
class OneShotClient {
  constructor(relayerUrl = "https://api.1shot.xyz") {
    this.relayerUrl = relayerUrl.replace(/\/$/, "");
    this.headers = { "Content-Type": "application/json" };
  }

  /**
   * Relay a transaction via 1Shot's permissionless relayer.
   * Uses EIP-7710 userOperation format for smart accounts.
   *
   * @param {object} params
   * @param {string} params.smartAccount  - Smart account address
   * @param {string} params.target        - Target contract address
   * @param {string} params.value         - Value in wei (as string/bigint)
   * @param {string} params.callData      - ABI-encoded call data (hex)
   * @param {number} params.chainId       - Chain ID
   * @param {object} params.policy        - Policy metadata for logging
   * @returns {object} { success, txHash, userOpHash, error }
   */
  async relayTransaction({ smartAccount, target, value, callData, chainId, policy }) {
    const endpoint = `${this.relayerUrl}/v1/relay`;

    const payload = {
      jsonrpc: "2.0",
      id: Date.now(),
      method: "eth_sendUserOperation",
      params: [
        {
          sender: smartAccount,
          target: target,
          value: "0x" + BigInt(value || 0).toString(16),
          callData: callData || "0x",
          chainId: chainId,
        },
        // 1Shot public relayer entry point (EIP-7710)
        "0x0000000071727De22E5E9d8BAf0edAc6f37da032",
      ],
    };

    try {
      console.log(`[1Shot] Relaying tx: ${smartAccount} -> ${target} (${Number(BigInt(value || 0)) / 1e18} ETH)`);

      const response = await axios.post(endpoint, payload, {
        headers: this.headers,
        timeout: 30000,
      });

      const { result, error } = response.data;

      if (error) {
        console.error("[1Shot] Relayer error:", error);
        return {
          success: false,
          error: error.message || JSON.stringify(error),
          userOpHash: null,
          txHash: null,
        };
      }

      console.log("[1Shot] UserOp submitted:", result);

      // Poll for receipt
      const receipt = await this._waitForReceipt(result, chainId);
      return {
        success: receipt.success,
        userOpHash: result,
        txHash: receipt.txHash,
        blockNumber: receipt.blockNumber,
        error: receipt.error || null,
      };
    } catch (err) {
      console.error("[1Shot] Request failed:", err.message);
      return {
        success: false,
        error: err.message,
        userOpHash: null,
        txHash: null,
      };
    }
  }

  /**
   * Poll for userOperation receipt via 1Shot API
   */
  async _waitForReceipt(userOpHash, chainId, maxAttempts = 20, intervalMs = 3000) {
    for (let i = 0; i < maxAttempts; i++) {
      await new Promise((r) => setTimeout(r, intervalMs));

      try {
        const response = await axios.post(
          `${this.relayerUrl}/v1/relay`,
          {
            jsonrpc: "2.0",
            id: Date.now(),
            method: "eth_getUserOperationReceipt",
            params: [userOpHash],
          },
          { headers: this.headers, timeout: 10000 }
        );

        const { result } = response.data;
        if (result) {
          return {
            success: result.success ?? true,
            txHash: result.receipt?.transactionHash || result.transactionHash,
            blockNumber: result.receipt?.blockNumber,
          };
        }
      } catch (err) {
        // Continue polling
      }
    }

    return {
      success: false,
      txHash: null,
      error: "Receipt polling timeout after 60s",
    };
  }

  /**
   * Get relayer status / health check
   */
  async healthCheck() {
    try {
      const response = await axios.get(`${this.relayerUrl}/health`, {
        headers: this.headers,
        timeout: 5000,
      });
      return { online: true, data: response.data };
    } catch (err) {
      return { online: false, error: err.message };
    }
  }

  /**
   * Estimate gas for a userOperation
   */
  async estimateGas({ smartAccount, target, value, callData, chainId }) {
    try {
      const response = await axios.post(
        `${this.relayerUrl}/v1/relay`,
        {
          jsonrpc: "2.0",
          id: Date.now(),
          method: "eth_estimateUserOperationGas",
          params: [
            {
              sender: smartAccount,
              target: target,
              value: "0x" + BigInt(value || 0).toString(16),
              callData: callData || "0x",
              chainId: chainId,
            },
            "0x0000000071727De22E5E9d8BAf0edAc6f37da032",
          ],
        },
        { headers: this.headers, timeout: 10000 }
      );

      return response.data.result || null;
    } catch (err) {
      return null;
    }
  }
}

module.exports = OneShotClient;
