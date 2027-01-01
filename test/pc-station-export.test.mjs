import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createIntegratedAir } from "../src/integratedAir.mjs";
import { createHttpServer } from "../src/httpServer.mjs";

test("PC station exports keep slave boundaries, point identity and read/write function codes", async () => {
  const station = createIntegratedAir(JSON.parse(readFileSync(new URL("../fixtures/integrated/station.json", import.meta.url))));
  const original = station.getPointTable();
  const server = createHttpServer(station);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = "http://127.0.0.1:" + server.address().port + "/api/point-table.pc";
    const rows = (await (await fetch(url)).json()).rows;
    assert.equal(rows.length, 153);
    assert.equal(new Set(rows.map(row => row.设备名称)).size, 13);
    assert.equal(new Set(rows.map(row => row.从站 + "/" + row.点位标识)).size, 153);
    for (let unit = 1; unit <= 11; unit++) {
      const response = await fetch(url + ".csv?slave=" + unit);
      const file = decodeURIComponent(response.headers.get("content-disposition").split("UTF-8''")[1]);
      assert.ok(file.startsWith("U" + String(unit).padStart(2,"0") + "-"));
      const csv = await response.text();
      const [header, ...points] = csv.split("\n");
      assert.match(header, /从站,读功能码,写功能码/);
      assert.equal(points.length, original.filter(row => row.unitId === unit).length);
      assert(points.every(line => line.split(",")[4] === String(unit)));
    }
    assert.equal(rows.filter(row => row.数据类型 === "bool" && row.读功能码 === "01" && row.写功能码 === "05").length, 8);
    assert.equal(rows.filter(row => row.读功能码 === "03" && row.写功能码 === "16").length, 2);
    assert.equal(rows.filter(row => row.读功能码 === "03" && row.写功能码 === "06").length, 3);
    assert.equal(rows.filter(r => r.状态映射 === "0=正常;1=轻故障;2=重故障").length,10);
    assert.equal(rows.filter(r => r.额定功率 && r.公称容积流量).length,5);
    assert.deepEqual(rows.filter(r => r.点位标识 === "startStopCommand").map(r => [r.设备类型,r.启动值,r.停机值]),
      [[1,2],[3,1],[1,2]].map(pair => ["变频螺杆空压机",...pair]));
    assert.equal(rows.filter(r => r.自复位毫秒 === 600 && r.读取未命中 === 1 && r.允许下限 === 0 && r.允许上限 === 1).length,8);
    assert.equal(rows.filter(r => r.允许下限 === 0 && r.允许上限 === 10).length,2);
    assert.equal(rows.filter(r => r.从站 >= 6 && [r.启动值,r.停机值,r.加载值,r.卸载值].some(v => v != null)).length,0);
    assert.equal(rows.filter(r=>r.点位标识==="maintainStatus" && r.数据类型==="uint16" && r.状态映射==="0=正常;1=保养到期").length,7);
    assert.equal(rows.filter(r=>r.点位名称.includes("露点") && r.单位==="℃" && /^v/.test(r.点位标识)).length,4);
    assert.equal(rows.filter(r=>r.点位标识==="inputPower" && r.单位==="kW").length,5);
    assert.equal(rows.filter(r=>r.点位标识==="currentLoadRate").length,2);
    assert.equal(rows.filter(r=>r.点位名称==="工作阶段")[0].状态映射.split(";").length,11);
    assert.equal(rows.filter(r=>r.状态映射 && r.数据类型!=="uint16").length,0);
    assert.deepEqual(station.getPointTable(), original);
  } finally {
    server.close();
  }
});
