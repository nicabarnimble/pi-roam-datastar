/** Datastar v1.0.5 wire protocol; independent of Roam, Chord and the counter. */
const encode = new TextEncoder();
const maxSignals = 1024;
const eof = new Uint8Array();
const heartbeat = encode.encode(": heartbeat\n\n");

export const sseHeaders = {
  "Cache-Control": "no-store, no-transform",
  "X-Accel-Buffering": "no",
};

function event(type: string, key: string, value: string): string {
  return `event: ${type}\n${value.split(/\r\n|\r|\n/).map((line) => `data: ${key} ${line}\n`).join("")}\n`;
}

export function patches(html: string, signals: Record<string, unknown>): Uint8Array {
  return encode.encode(event("datastar-patch-elements", "elements", html) +
    event("datastar-patch-signals", "signals", JSON.stringify(signals)));
}

export function decodeSignals(text: string): Record<string, unknown> {
  if (encode.encode(text).byteLength > maxSignals) throw new RangeError("Signals too large");
  const value: unknown = JSON.parse(text);
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Expected a signals object");
  return value as Record<string, unknown>;
}

export const signalBodyLimit = maxSignals;

/** One replaceable pending value, one waiting pull at most. No replay buffer. */
export function latest<T>(signal: AbortSignal, render: (value: T) => Uint8Array, heartbeatMs = 15_000) {
  let pending: { value: T } | undefined;
  let wake: (() => void) | undefined;
  return {
    push(value: T) {
      if (signal.aborted) return;
      pending = { value };
      wake?.();
    },
    async read(): Promise<Uint8Array> {
      if (wake !== undefined) throw new Error("SSE reads must be serial");
      if (!signal.aborted && pending === undefined) {
        await new Promise<void>((resolve) => {
          const ready = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", ready);
            wake = undefined;
            resolve();
          };
          const timer = setTimeout(ready, heartbeatMs);
          wake = ready;
          signal.addEventListener("abort", ready, { once: true });
        });
      }
      const next = pending;
      pending = undefined;
      if (signal.aborted) return eof;
      return next === undefined ? heartbeat : render(next.value);
    },
  };
}
