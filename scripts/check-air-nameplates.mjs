// Read-only preflight for the two isolated air-station demos.
// node scripts/check-air-nameplates.mjs <runtime/config> <PLC hub URL>
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const [, , dir, hub] = process.argv;
assert(dir && hub, "Expected runtime/config directory and PLC hub URL");
const read = async (name) => JSON.parse(await readFile(join(dir, name), "utf8"));
async function get(path) {
  const res = await fetch(new URL(path, hub), { signal: AbortSignal.timeout(5000) });
  assert(res.ok, path + " HTTP " + res.status);
  return res.json();
}
function unique(rows, match, label) {
  const found = rows.filter(match);
  assert.equal(found.length, 1, label + " missing or duplicate");
  return found[0];
}
const cfg = await read("current.json");
const ctrl = await read("ctrlParam.json");
const { projects } = await get("/api/projects");
for (const [project, port, prefix] of [
  ["edge-air-primary", 15020, "p-f7f793e7"],
  ["platform-compressed-air", 15023, "p-258e2a4b"],
]) {
  const group = prefix + "-group-air-station-001";
  const { modbus } = unique(projects, p => p.id === project, project);
  assert(modbus.running && modbus.port === port, project + " Modbus port");
  const driver = unique(cfg.box.flatMap(b => b.equipment), d => d.setting.port === port, project);
  const controls = unique(ctrl.param, g => g.groupId === group, group).equipmentControlConfig;
  const devices = cfg.devices.filter(d => d.equipmentGroupId === group && d.code.endsWith("AirCompressor"));
  const { rows } = await get("/api/projects/" + project + "/device-nameplates");
  const plates = rows.filter(r => r.deviceType.endsWith("AirCompressor"));
  assert.equal(plates.length, 7, project);
  assert.equal(devices.length, 7, group);
  assert.equal(new Set(devices.map(d => d.name)).size, 7, group);
  for (const d of devices) {
    const label = project + " " + d.name;
    assert(d.monitorParameter.some(p => p.groupPoint?.startsWith(driver.interfaceCode.replace(/^SB-/, "") + "-")), label + " driver");
    const plate = unique(plates, r => r.deviceName === d.name && r.deviceType === d.code, label);
    const control = unique(controls, c => c.equipmentId === d.id, label);
    for (const [key, value] of [["power", plate.ratedPowerKw], ["flow", plate.nominalFlowM3Min]]) {
      const prop = unique(d.customProperty, p => p.propertyCode === key, label);
      assert(Number.isFinite(value) && value > 0, label + " " + key);
      assert.equal(Number(prop.propertyValue), value, label + " " + key);
    }
    // Loaded range only. The simulator rounds power before converting to current.
    const amps = load => Math.round(plate.ratedPowerKw * (0.16 + 0.0088 * load) * 100) / 100 * 1.92;
    const range = {
      centrifugal: ["motorCurrent", amps(25), amps(100)],
      "screw-vfd": ["motorOutputFrequency", 33.2, 50],
      "screw-fixed": ["", "", ""],
    }[plate.modelVariant];
    assert(range, label + " model");
    assert.equal(d.loadCode || "", range[0], label + " loadCode");
    for (const row of [d, control]) {
      for (const [key, expected] of [["minLoadVal", range[1]], ["maxLoadVal", range[2]]]) {
        const v = row[key];
        assert(expected === "" ? !String(v ?? "") : Math.abs(Number(v) - expected) <= 0.0051,
          label + " " + key + " " + v + " expected " + expected);
      }
    }
  }
  console.log("CHECK_OK", project, port, devices.length, plates.reduce((sum, r) => sum + r.nominalFlowM3Min, 0), "m³/min");
}
