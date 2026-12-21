import { method, obj, plugin, str } from "@earendil-works/pi-roam/v1";

export const relay = plugin("test.counter-relay");
export const RelayFixture = relay.local("fixture", {
  version: 1, params: {}, members: { configure: method(obj({ origin: str(), proof: str() })) },
});
