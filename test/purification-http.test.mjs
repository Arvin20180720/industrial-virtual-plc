import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { startVirtualPlc } from "../server.mjs";
import { samplePurificationPointValue } from "../src/purificationHttpAdapter.mjs";

const CUSTOMER_PATH = "/platform-data/api/wh_shengchankj/HuoQuShiXuBiaoShuJu";

test("PURIFICATION-HTTP-V2-AT-001 exposes authenticated customer-compatible timeseries data", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "purification-http-v2-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const configuration = JSON.parse(await readFile(new URL("../fixtures/purification-station.sim.json", import.meta.url), "utf8"));
  const contractPath = join(directory, "contract.json");
  await writeFile(contractPath, JSON.stringify({
    schemaVersion: "purification-single-line-http-simulator/v2",
    organizationId: "electrolysis-4-line-1",
    sourceLineId: "purification-line-03",
    lineName: "电解四厂 1#净化线",
    points: [
      {
        pointId: "fan-frequency",
        pointCode: "SIM.FAN.FREQUENCY",
        pointName: "主排风机频率",
        pointRole: "induced_draft_fan_frequency",
        sourceTag: "purification-line-03-fan.frequency",
        unit: "Hz",
        dataType: "float32",
        baseline: 44,
        min: 0,
        max: 50,
        noise: 0,
      },
      {
        pointId: "line-energy",
        pointCode: "SIM.LINE.ENERGY",
        pointName: "净化线累计电量",
        pointRole: "purification_line_energy",
        sourceTag: "purification-line-03-process.electricity",
        unit: "kWh",
        dataType: "float32",
        baseline: 10000,
        min: 0,
        max: 999999999,
        noise: 0,
        counterRatePerHour: 1200,
      },
      {
        pointId: "fan-vibration",
        pointCode: "SIM.FAN.VIBRATION",
        pointName: "主排风机振动",
        pointRole: "fan_bearing_vibration",
        sourceTag: "purification-line-03-fan.vibration",
        unit: "mm/s",
        dataType: "float32",
        baseline: 2.5,
        min: 0,
        max: 20,
        noise: 0,
      },
      {
        pointId: "system-total-flow",
        pointCode: "SIM.SYSTEM.TOTAL_FLOW",
        pointName: "系统总风量",
        pointRole: "system_total_flow",
        sourceTag: "purification-line-03-process.total-flow",
        unit: "m3/h",
        dataType: "float32",
        baseline: 85000,
        min: 0,
        max: 180000,
        noise: 0,
      },
      {
        pointId: "feeding-pressure",
        pointCode: "SIM.FEEDING.PRESSURE",
        pointName: "超浓相风机出口压力",
        pointRole: "feeding_fan_outlet_pressure",
        sourceTag: "purification-line-03-transport.outlet-pressure",
        unit: "kPa",
        dataType: "float32",
        baseline: 5.5,
        min: 1.5,
        max: 11,
        noise: 0,
      },
      {
        pointId: "filter-recovery",
        pointCode: "SIM.FILTER.RECOVERY",
        pointName: "除尘器压差恢复率",
        pointRole: "filter_pressure_recovery_rate",
        sourceTag: "purification-line-03-bagFilter.recovery",
        unit: "%",
        dataType: "float32",
        baseline: 13.5,
        min: 0,
        max: 100,
        noise: 0,
      },
    ],
    scenarios: [
      { id: "S00", name: "正常稳定运行" },
      { id: "S05", name: "主排烟机高频节流" },
      { id: "D01", name: "主排烟机轴承劣化" },
    ],
  }));

  const previousKey = process.env.VPLC_HTTP_APP_KEY;
  const previousSecret = process.env.VPLC_HTTP_APP_SECRET;
  process.env.VPLC_HTTP_APP_KEY = "test-key";
  process.env.VPLC_HTTP_APP_SECRET = "test-secret";
  context.after(() => {
    if (previousKey === undefined) delete process.env.VPLC_HTTP_APP_KEY; else process.env.VPLC_HTTP_APP_KEY = previousKey;
    if (previousSecret === undefined) delete process.env.VPLC_HTTP_APP_SECRET; else process.env.VPLC_HTTP_APP_SECRET = previousSecret;
  });

  const application = await startVirtualPlc({
    config: configuration,
    restPort: 0,
    modbusPort: 0,
    autoTickSeconds: 0,
    httpContractPath: contractPath,
  });
  context.after(() => application.close());

  const health = await json(application.rest.url, "/health");
  assert.equal(health.purificationHttp.enabled, true);
  assert.equal(health.purificationHttp.pointCount, 6);

  const unauthorized = await fetch(`${application.rest.url}${CUSTOMER_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ BIANHAO: "purification-line-03-fan", DONGTAISHX: "frequency" }),
  });
  assert.equal(unauthorized.status, 401);

  const baseline = await query(application.rest.url, "frequency");
  assert.equal(baseline.code, "0");
  assert.ok(baseline.data.list.length >= 2);
  assert.ok(baseline.data.list.every((row) => row.BIANHAO === "purification-line-03-fan" && row.SOURCE === "HTTP_SIM"));

  const energy = await query(application.rest.url, "electricity", "purification-line-03-process");
  assert.ok(energy.data.list.length >= 2);
  assert.ok(Number(energy.data.list.at(-1).ZHI) > Number(energy.data.list[0].ZHI), "daily counter must advance monotonically");

  const totalFlow = await query(application.rest.url, "total-flow", "purification-line-03-process");
  assert.ok(totalFlow.data.list.every((row) => Number(row.ZHI) > 60000 && Number(row.ZHI) < 100000), "normal system flow must stay on the 85,000 m3/h engineering scale");
  const feedingPressure = await query(application.rest.url, "outlet-pressure", "purification-line-03-transport");
  assert.ok(feedingPressure.data.list.every((row) => Number(row.ZHI) >= 4.5 && Number(row.ZHI) <= 7), "normal feeding pressure must stay inside the configured 4.5-7 kPa boundary");
  const filterRecovery = await query(application.rest.url, "recovery", "purification-line-03-bagFilter");
  assert.ok(filterRecovery.data.list.every((row) => Number(row.ZHI) >= 10 && Number(row.ZHI) <= 17), "normal filter recovery must use event recovery percent rather than air-header recovery scale");

  await post(application.rest.url, "/api/http-simulator/scenario", { scenarioId: "S05", phase: "hold" });
  const highFrequency = await query(application.rest.url, "frequency");
  assert.ok(Number(highFrequency.data.list.at(-1).ZHI) > Number(baseline.data.list.at(-1).ZHI));

  await post(application.rest.url, "/api/http-simulator/scenario", { scenarioId: "D01", phase: "hold" });
  const vibration = await query(application.rest.url, "vibration");
  assert.ok(Number(vibration.data.list.at(-1).ZHI) >= 4);
  assert.ok(vibration.data.list.every((row) => row.SCENARIO_ID === "D01"));
});

test("PURIFICATION-HTTP-V2-AT-002 keeps lifetime counters monotonic while applying bounded day-to-day variation", () => {
  const point = {
    pointId: "customer-air-counter",
    pointRole: "transport_air_total",
    sourceTag: "purification-line-03-process.transport_air_total",
    unit: "m3",
    dataType: "float32",
    baseline: 10_000,
    min: 0,
    max: 999_999_999,
    noise: 0,
    counterRatePerHour: 4_200,
    counterDailyVariationPercent: 2.5,
    counterDailyVariationReferenceDate: "2026-08-19",
    origin: "customer-calibration-test",
  };
  const simulator = { getTag() { throw new Error("contract-only"); } };
  const scenario = { id: "S00", phase: "normal", activatedAt: 0 };
  const dayDelta = (localDate) => {
    const start = new Date(`${localDate}T00:00:00+08:00`);
    const end = new Date(start.getTime() + 86_400_000);
    const startValue = Number(samplePurificationPointValue(simulator, point, start, scenario).value);
    const endValue = Number(samplePurificationPointValue(simulator, point, end, scenario).value);
    return endValue - startValue;
  };
  const calibratedDailyTotal = point.counterRatePerHour * 24;
  assert.ok(Math.abs(dayDelta("2026-08-19") - calibratedDailyTotal) <= 0.01, "reference day must return exactly to the customer calibration centre");
  const neighboringTotals = ["2026-08-17", "2026-08-18", "2026-08-20", "2026-08-21"].map(dayDelta);
  assert.ok(new Set(neighboringTotals.map((value) => value.toFixed(2))).size > 1, "neighboring daily totals must not repeat a synthetic constant");
  assert.ok(neighboringTotals.every((value) => Math.abs(value / calibratedDailyTotal - 1) <= 0.0251), "daily variation must stay inside the configured band");
  const beforeMidnight = Number(samplePurificationPointValue(simulator, point, new Date("2026-08-18T23:59:59+08:00"), scenario).value);
  const afterMidnight = Number(samplePurificationPointValue(simulator, point, new Date("2026-08-19T00:00:01+08:00"), scenario).value);
  assert.ok(afterMidnight > beforeMidnight, "lifetime counter must remain monotonic across the local-day boundary");
});

test("PURIFICATION-HTTP-V2-AT-003 applies the E1 customer shift and integer process calibration", () => {
  const simulator = { getTag() { throw new Error("contract-only"); } };
  const scenario = { id: "S00", phase: "normal", activatedAt: 0 };
  const processPoint = (pointId, pointRole, baseline, min, max, patch = {}) => ({
    pointId,
    pointRole,
    sourceTag: `purification-line-03-process.${pointRole}`,
    unit: pointRole.includes("temperature") ? "degC" : "Pa",
    dataType: "float32",
    baseline,
    min,
    max,
    noise: 4,
    origin: "customer-calibration-20260828-e1-shift-correction",
    ...patch,
  });
  const realtimePoints = [
    [processPoint("pot-pressure", "pot_branch_1_negative_pressure", 315, 280, 350), 280, 350],
    [processPoint("system-resistance", "system_duct_pressure_drop", 4680, 4500, 5500, { noise: 12 }), 4500, 5500],
    [processPoint("hf-filter-dp", "hf_filter_average_pressure_drop", 650, 600, 700, { noise: 8 }), 600, 700],
    [processPoint("tower-dp", "tower_pressure_drop", 830, 700, 900, { noise: 8 }), 700, 900],
    [processPoint("pot-temperature", "pot_branch_1_temperature", 139, 118, 140, { noise: 0, seasonalProfile: "e1-pot-flue-temperature" }), 138, 140],
  ];
  for (let hour = 0; hour < 24; hour += 1) {
    const sampledAt = new Date(`2026-08-28T${String(hour).padStart(2, "0")}:00:00+08:00`);
    for (const [point, min, max] of realtimePoints) {
      const value = Number(samplePurificationPointValue(simulator, point, sampledAt, scenario).value);
      assert.ok(Number.isInteger(value), `${point.pointRole} must be an integer`);
      assert.ok(value >= min && value <= max, `${point.pointRole} must stay inside ${min}-${max}`);
    }
  }
  const winterTemperaturePoint = realtimePoints.at(-1)[0];
  for (let hour = 0; hour < 24; hour += 1) {
    const value = Number(samplePurificationPointValue(simulator, winterTemperaturePoint, new Date(`2027-01-15T${String(hour).padStart(2, "0")}:00:00+08:00`), scenario).value);
    assert.ok(value >= 118 && value <= 122, "winter pot flue temperature must stay inside 120±2°C");
  }

  const shiftStart = new Date("2026-08-28T08:00:00+08:00");
  const shiftEnd = new Date("2026-08-28T20:00:00+08:00");
  const counter = (pointId, pointRole, rate, unit, patch = {}) => ({
    pointId,
    pointRole,
    sourceTag: `purification-line-03-process.${pointRole}`,
    unit,
    dataType: "float64",
    baseline: 10_000,
    min: 0,
    max: 9_999_999_999,
    noise: 0,
    counterRatePerHour: rate,
    counterFlatRate: true,
    origin: "customer-calibration-20260828-e1-shift-correction",
    ...patch,
  });
  const counters = {
    electricity: counter("line-energy", "purification_line_energy", 58_000 / 12, "kWh"),
    water: counter("utility-water", "utility_water_total", 360 / 12, "m3"),
    air: counter("transport-air", "transport_air_total", 1_150 / 12, "m3"),
    reagent: counter("desul-reagent", "desul_reagent_feed_total", 19_000 / 12, "kg"),
    tailAsh: counter("tail-ash", "tail_ash_total", 19_000 / 12 * 1.5, "kg", {
      counterFormula: "desul_reagent_feed_total * 1.5",
      counterDerivedFromRole: "desul_reagent_feed_total",
      counterMultiplier: 1.5,
    }),
  };
  const shiftDelta = (point) => Number(samplePurificationPointValue(simulator, point, shiftEnd, scenario).value)
    - Number(samplePurificationPointValue(simulator, point, shiftStart, scenario).value);
  assert.equal(shiftDelta(counters.electricity), 58_000);
  assert.equal(shiftDelta(counters.water), 360);
  assert.equal(shiftDelta(counters.air), 1_150);
  assert.equal(shiftDelta(counters.reagent), 19_000);
  assert.equal(shiftDelta(counters.tailAsh), shiftDelta(counters.reagent) * 1.5);
  assert.equal(counters.tailAsh.counterFormula, "desul_reagent_feed_total * 1.5");
});

async function query(baseUrl, property, equipment = "purification-line-03-fan") {
  const end = new Date();
  const start = new Date(end.getTime() - 60_000);
  const response = await fetch(`${baseUrl}${CUSTOMER_PATH}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      AppKey: "test-key",
      AppSecret: "test-secret",
    },
    body: JSON.stringify({
      BIANHAO: equipment,
      DONGTAISHX: property,
      starttime: businessTime(start),
      endtime: businessTime(end),
      pageSize: 100,
      currPage: 1,
    }),
  });
  assert.equal(response.status, 200);
  return response.json();
}

async function json(baseUrl, path) {
  const response = await fetch(`${baseUrl}${path}`);
  assert.equal(response.status, 200);
  return response.json();
}

async function post(baseUrl, path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 200);
  return response.json();
}

function businessTime(date) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date).replace("T", " ");
}
