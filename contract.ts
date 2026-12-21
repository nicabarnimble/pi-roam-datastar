import { editor, int, method, obj, participant, viewer } from "@earendil-works/pi-roam/v1";
import { datastarPlugin } from "./plugin.ts";

const messages = datastarPlugin.messages({ en: { read: "Read counter", write: "Increment counter" } });

export const Counter = datastarPlugin.thing("counter", {
  version: 1,
  make: { atLeast: editor },
  state: { count: int() },
  methods: { increment: method() },
  ticks: {
    read: { label: messages.message("read"), gives: ["count"], atLeast: viewer },
    write: { label: messages.message("write"), gives: ["read", "increment"], atLeast: participant },
  },
});

// Local-only; no endpoint. Counts data watches, not the separate abortWhenLost watches.
export const StreamDiagnostics = datastarPlugin.local("stream-diagnostics", {
  version: 1,
  params: {},
  members: { watches: method(obj({}), int()) },
});
