import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("regenerating 15023 preserves its own ratings even when 15020 changes order and power", async t => {
  const root = await mkdtemp(join(tmpdir(), "air-ratings-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const script = "scripts/generate-demo-station-fixtures.mjs";
  const source = "fixtures/air-station-demo.sim.json";
  const target = "fixtures/air-station-pc-demo.sim.json";
  const read = async path => JSON.parse(await readFile(path, "utf8"));
  const ratings = cfg => Object.fromEntries(cfg.devices.filter(d => d.deviceTypeCode.endsWith("AirCompressor"))
    .map(d => [d.id, [d.ratedPowerKw, d.ratedFlowM3Min]]));
  await mkdir(join(root, "scripts"));
  await mkdir(join(root, "fixtures"));
  await copyFile(script, join(root, script));
  const light = await read(source);
  const expected = ratings(await read(target));
  assert.equal(Object.keys(expected).length, 7);
  assert.deepEqual(expected["ac-centrifugal-03"], [640, 340]);
  assert.deepEqual(ratings(light)["ac-centrifugal-03"], [320, 165]);
  for (let pass = 0; pass < 2; pass++) {
    if (pass) {
      light.devices[0].ratedPowerKw = 123;
      light.devices.reverse();
    }
    await writeFile(join(root, source), JSON.stringify(light));
    execFileSync(process.execPath, [script], { cwd: root });
    assert.deepEqual(ratings(await read(join(root, target))), expected);
  }
});
