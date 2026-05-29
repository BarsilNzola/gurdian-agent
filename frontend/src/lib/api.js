const BASE = "/api";

async function request(path, options = {}) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { "Content-Type": "application/json", ...options.headers },
    ...options,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export const api = {
  health: () => request("/health"),

  agentAddress: () => request("/agent/address"),

  policies: (ownerAddress) => request(`/policies/${ownerAddress}`),

  policy: (policyId) => request(`/policy/${policyId}`),

  executions: (policyId) => request(`/policy/${policyId}/executions`),

  summary: (policyId) => request(`/policy/${policyId}/summary`),

  evaluate: (body) =>
    request("/agent/evaluate", { method: "POST", body: JSON.stringify(body) }),

  execute: (body) =>
    request("/agent/execute", { method: "POST", body: JSON.stringify(body) }),

  balance: (address) => request(`/balance/${address}`),

  gas: () => request("/gas"),
};

// WebSocket live event stream
export function connectWS(onMessage) {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const wsUrl = `${protocol}//${window.location.host}/ws`;
  const ws = new WebSocket(wsUrl);

  ws.onopen = () => console.log("[WS] Connected");
  ws.onmessage = (e) => {
    try {
      const msg = JSON.parse(e.data);
      onMessage(msg);
    } catch {}
  };
  ws.onerror = (e) => console.error("[WS] Error", e);
  ws.onclose = () => {
    console.log("[WS] Disconnected - reconnecting in 3s");
    setTimeout(() => connectWS(onMessage), 3000);
  };

  return ws;
}
