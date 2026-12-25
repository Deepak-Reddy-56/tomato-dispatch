// Browser-only API transport; no token or customer data is persisted.
export const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const terminal = new Set(["DELIVERED", "CANCELLED"]);

export class HttpError extends Error {
  constructor(status, message) {
    super(`${status} ${message}`);
    this.status = status;
  }
}

export function createClient(observe = () => {}) {
  return async function api(path, { method = "GET", token, body, headers = {}, measure = true } = {}) {
    const started = performance.now();
    let success = false;
    try {
      const response = await fetch(path, {
        method,
        signal: AbortSignal.timeout(15000),
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...headers,
        },
        body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
      });
      const raw = await response.text();
      if (!response.ok) {
        let message = "Request failed";
        try { message = JSON.parse(raw).error?.message ?? message; } catch {}
        throw new HttpError(response.status, String(message).slice(0, 180));
      }
      const result = raw ? JSON.parse(raw) : null;
      success = true;
      return result;
    } finally {
      if (measure) observe({ elapsed: performance.now() - started, success });
    }
  };
}

/** Bounded, line-oriented SSE decoder handles CRLF across network chunks and
 * multiple data lines. The server emits a JSON tracking snapshot per event. */
export class SseDecoder {
  #line = "";
  #data = [];
  #size = 0;
  push(chunk) {
    const events = [];
    this.#line += chunk;
    if (this.#line.length > 262144) throw new Error("Tracking event too large");
    let newline;
    while ((newline = this.#line.indexOf("\n")) !== -1) {
      const line = this.#line.slice(0, newline).replace(/\r$/, "");
      this.#line = this.#line.slice(newline + 1);
      if (line === "") {
        if (this.#data.length) events.push(this.#data.join("\n"));
        this.#data = [];
        this.#size = 0;
      } else if (line.startsWith("data:")) {
        const data = line.slice(5).replace(/^ /, "");
        this.#size += data.length;
        if (this.#size > 262144) throw new Error("Tracking event too large");
        this.#data.push(data);
      }
    }
    return events;
  }
}

export function percentile95(samples) {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * .95) - 1];
}

export function isTerminal(status) { return terminal.has(status); }

export async function streamOrder(order, signal, onSnapshot, onConnection) {
  // The API refreshes snapshots at least every 15 s. Cancel silent or failed
  // connections and reconnect with bounded backoff; never retry expired auth.
  let delay = 1000;
  while (!signal.aborted) {
    const attempt = new AbortController();
    const combined = AbortSignal.any([signal, attempt.signal]);
    let timer;
    let reader;
    let received = false;
    const arm = milliseconds => {
      clearTimeout(timer);
      timer = setTimeout(() => attempt.abort(), milliseconds);
    };
    try {
      onConnection("connecting");
      arm(15000);
      const response = await fetch(`/api/orders/${order.id}/track`, {
        signal: combined,
        headers: { Authorization: `Bearer ${order.customer.token}`, Accept: "text/event-stream" },
      });
      if ([401, 403, 404].includes(response.status)) {
        onConnection("unavailable");
        return;
      }
      if (!response.ok || !response.body) throw new Error("Tracking unavailable");
      const decoder = new TextDecoder();
      const parser = new SseDecoder();
      reader = response.body.getReader();
      arm(35000);
      while (!combined.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        arm(35000);
        for (const payload of parser.push(decoder.decode(value, { stream: true }))) {
          const next = JSON.parse(payload);
          if (next.order_id !== order.id) continue;
          if (!received) { received = true; delay = 1000; onConnection("live"); }
          onSnapshot(next);
          if (isTerminal(next.status)) { onConnection("complete"); return; }
        }
      }
    } catch {
      if (signal.aborted) return;
    } finally {
      clearTimeout(timer);
      await reader?.cancel().catch(() => {});
    }
    if (signal.aborted) return;
    onConnection("reconnecting");
    await sleep(delay);
    delay = Math.min(delay * 2, 8000);
  }
}

export async function signMockPayment(order) {
  // Required public evaluation-only secret. No private signing/provider key
  // is ever sent to this browser.
  const body = JSON.stringify({
    id: crypto.randomUUID(), type: "payment.succeeded",
    data: { order_id: order.id, amount: order.total },
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode("whsec_aiopen_r2_test"),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}.${body}`));
  const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return { body, headers: { "X-Signature": `t=${timestamp},v1=${hex}` } };
}
