import assert from "node:assert/strict";
import test from "node:test";

import { validateTunnelForm } from "../tunnel/form.ts";

const base = {
  name: "tunnel",
  type: 1,
  inNodeId: [{ nodeId: 1 }],
  flow: 1,
  trafficRatio: 1,
  inIp: "",
  ipPreference: "",
  status: 1,
};
const nodes = [{ id: 1, name: "entry", status: 1 }];

test("tunnel form rejects domains and illegal entry IPs but accepts IPv4/IPv6", () => {
  assert.deepEqual(
    validateTunnelForm({ ...base, inIp: "192.0.2.10\n2001:db8::10" }, nodes),
    {},
  );
  for (const bad of ["example.com", "192.0.2.10:30000", "0.0.0.0", "::"]) {
    const errors = validateTunnelForm({ ...base, inIp: bad }, nodes);

    assert.ok(errors.inIp, bad);
  }
});
