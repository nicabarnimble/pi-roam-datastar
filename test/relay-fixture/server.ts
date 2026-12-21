import { defineFacet } from "@earendil-works/pi-roam/v1";
import { Http } from "@earendil-works/pi-roam/v1/server";
import { RelayFixture, relay } from "./contract.ts";

export default defineFacet((host, self) => {
  let settings: Readonly<{ origin: string; proof: string }> | undefined;
  host.serve(RelayFixture, () => ({ configure: async (config) => { settings = config; return null; } }));
  self.contribute(Http, { relays: [{ name: relay.name, verify(request) {
    if (settings && request.headers.get("x-counter-proxy-proof") === settings.proof) return { origin: settings.origin };
  } }] });
});
