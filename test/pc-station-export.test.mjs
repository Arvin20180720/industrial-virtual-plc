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
    assert.equal(rows.length, 475);
    assert.equal(new Set(rows.map(row => row.设备名称)).size, 13);
    assert.equal(new Set(rows.map(row => row.从站 + "/" + row.点位标识)).size, 475);
    for (let unit = 1; unit <= 11; unit++) {
      const csv = await (await fetch(url + ".csv?slave=" + unit)).text();
      const [header, ...points] = csv.split("\n");
      assert.match(header, /从站,读功能码,写功能码/);
      assert.equal(points.length, original.filter(row => row.unitId === unit).length);
      assert(points.every(line => line.split(",")[4] === String(unit)));
    }
    assert.equal(rows.filter(row => row.数据类型 === "bool" && row.读功能码 === "01" && row.写功能码 === "05").length, 8);
    assert.equal(rows.filter(row => row.读功能码 === "03" && row.写功能码 === "16").length, 2);
    assert.equal(rows.filter(row => row.读功能码 === "03" && row.写功能码 === "06").length, 3);
    assert.deepEqual(station.getPointTable(), original);
  } finally {
    server.close();
  }
});
