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

test("NETWORK-AT-004 picker and address respect each project's listener", async () => {
  const { runInNewContext } = await import("node:vm");
  const script = hubMaintenancePage("local").split("<script>").find(s => s.includes("const nativeFetch")).split("</script>")[0];
  const projects = ["127.0.0.1", "0.0.0.0", "192.0.2.5", "::1"].map((bindHost,i) => ({
    id: i ? String(i) : "local", name: "test", modbus: {bindHost,host:"192.0.2.1",port:15028+i},
  }));
  for (const preferredAddress of ["192.0.2.1", null]) {
    const options = [];
    const elements = {projectPicker:{appendChild:o=>options.push(o.textContent),addEventListener(){}},modbusAccessAddress:{},modbusAddressNote:{}};
    runInNewContext(script,{
      URL, URLSearchParams, window:{location:{search:""},fetch:async path=>({json:()=>path==="/api/projects"?{projects}:{preferredAddress}})},
      document:{querySelectorAll:()=>[],getElementById:id=>elements[id],createElement:()=>({})},
    });
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(elements.modbusAccessAddress.textContent,"127.0.0.1:15028");
    assert.deepEqual(options,["127.0.0.1:15028",preferredAddress?"192.0.2.1:15029":"未识别","192.0.2.5:15030","[::1]:15031"].map(s=>"test · "+s));
  }
});
