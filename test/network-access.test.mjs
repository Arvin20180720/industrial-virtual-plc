import assert from "node:assert/strict";
import test from "node:test";

import { createHubHttpServer } from "../src/hubHttpServer.mjs";
import { hubMaintenancePage } from "../src/hubMaintenancePage.mjs";
import { currentNetworkAccess } from "../src/networkAccess.mjs";

test("NETWORK-AT-001 prefers a physical LAN address over a tunnel address", () => {
  const result = currentNetworkAccess({
    utun4: [{ address: "198.18.0.1", family: "IPv4", internal: false }],
    en0: [{ address: "192.100.17.135", family: "IPv4", internal: false }],
    lo0: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
  });

  assert.equal(result.preferredAddress, "192.100.17.135");
  assert.deepEqual(result.addresses, [{ interface: "en0", address: "192.100.17.135" }]);
});

test("NETWORK-AT-002 exposes the current network address through the hub API", async (context) => {
  const server = createHubHttpServer({
    schemaVersion: "1.0.0",
    serviceVersion: "test",
    defaultProjectId: "none",
    projects: [],
    listProjects: () => [],
  }, {
    networkAccess: () => ({
      preferredAddress: "192.100.17.135",
      addresses: [{ interface: "en0", address: "192.100.17.135" }],
    }),
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/network-addresses`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    schemaVersion: "virtual-plc-network-addresses.v1",
    preferredAddress: "192.100.17.135",
    addresses: [{ interface: "en0", address: "192.100.17.135" }],
  });
});

test("NETWORK-AT-003 shows only the current reachable address in the maintenance UI", () => {
  const page = hubMaintenancePage("edge-air-primary");

  assert.match(page, /id="modbusAccessAddress"/);
  assert.match(page, /当前可用地址/);
  assert.doesNotMatch(page, /项目配置地址/);
  assert.doesNotMatch(page, /已不属于本机当前网卡/);
  assert.match(page, /network\.preferredAddress/);
});
