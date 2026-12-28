import { mkdir, readFile, writeFile } from "node:fs/promises";

const FIXTURE_ROOT = new URL("../fixtures/", import.meta.url);
const protocol = (name, port) => ({
  modbusTcp: {
    enabled: true,
    driverName: name,
    host: "127.0.0.1",
    port,
    interfaceCode: `VPLC-MODBUS-TCP-${port}`,
  },
});
const device = (unitId, id, name, deviceTypeCode, modelVariant, details = {}) => ({
  unitId,
  registerBase: 1,
  id,
  name,
  deviceTypeCode,
  modelVariant,
  ...details,
});
const numbered = (count, startUnit, make) => Array.from({ length: count }, (_, index) => make(index + 1, startUnit + index));
const stationPlcDevices = (devices, registerSpan = 100) => devices.map((item, index) => ({
  ...item,
  unitId: 1,
  registerBase: index * registerSpan + 1,
}));

const compressedAirSource = JSON.parse(await readFile(new URL("air-station-demo.sim.json", FIXTURE_ROOT), "utf8"));
// 15023 shares the device layout with 15020, but has its own compressor ratings (kW, m³/min).
const pcRatings = new Map([
  ["ac-centrifugal-01", [320, 165]],
  ["ac-centrifugal-02", [320, 165]],
  ["ac-centrifugal-03", [640, 340]],
  ["ac-centrifugal-04", [160, 80]],
  ["ac-centrifugal-05", [325, 166]],
  ["ac-screw-fixed-06", [110, 60]],
  ["ac-screw-vfd-07", [132, 68]],
]);
const compressedAir = {
  ...compressedAirSource,
  station: {
    ...compressedAirSource.station,
    id: "virtual-air-station-pc-demo-001",
    name: "轻量空压站PC示范接口",
  },
  protocols: protocol("通用过程平台空压示范站-虚拟PLC-ModbusTCP", 15023),
  devices: stationPlcDevices([
    ...compressedAirSource.devices.map((item) => {
      if (!item.deviceTypeCode.endsWith("AirCompressor")) return item;
      if (!pcRatings.has(item.id)) throw new Error("Missing PC compressor ratings: " + item.id);
      const [ratedPowerKw, ratedFlowM3Min] = pcRatings.get(item.id);
      return { ...item, ratedPowerKw, ratedFlowM3Min };
    }),
    device(49, "process-quality", "过程数据质量", "QualityIndicator", "data-quality"),
    device(50, "capability-availability", "设备能力可用性", "AvailabilityIndicator", "capability-availability"),
  ]),
};

const refrigeration = {
  schemaVersion: "1.0.0",
  domain: "refrigeration",
  station: { id: "virtual-refrigeration-station-demo-001", name: "五机制冷站示范虚拟 PLC", timezone: "Asia/Shanghai" },
  protocols: protocol("制冷示范站-虚拟PLC-ModbusTCP", 15024),
  runtime: { initialSupplyTemperatureC: 6.5, initialReturnTemperatureC: 12, targetTemperatureC: 6.5, thermalMassKwhPerC: 720, tickSeconds: 1 },
  loadProfile: { baseLoadKw: 3600, waveLoadKw: 500, minLoadKw: 1200, maxLoadKw: 6000, periodSeconds: 900 },
  devices: stationPlcDevices([
    ...numbered(5, 1, (index, unitId) => device(unitId, `chiller-${pad(index)}`, `${index}#冷水机组`, "WaterCooledChiller", "water-cooled", {
      ratedCoolingCapacityKw: 1200,
      ratedPowerKw: 220 + index * 3,
      nominalCop: round(1200 / (220 + index * 3), 2),
    })),
    ...numbered(5, 6, (index, unitId) => device(unitId, `chw-pump-${pad(index)}`, `${index}#冷冻水泵`, "ChilledWaterPump", "vfd-pump", {
      ratedPowerKw: 45,
      ratedFlowM3H: 260,
      ratedDifferentialPressureKpa: 220,
    })),
    ...numbered(5, 11, (index, unitId) => device(unitId, `chw-valve-${pad(index)}`, `${index}#冷冻水阀`, "ChilledWaterValve", "modulating-valve", { initialPosition: 100 })),
    ...numbered(5, 16, (index, unitId) => device(unitId, `cw-pump-${pad(index)}`, `${index}#冷却水泵`, "CoolingWaterPump", "vfd-pump", {
      ratedPowerKw: 55,
      ratedFlowM3H: 320,
      ratedDifferentialPressureKpa: 180,
    })),
    ...numbered(5, 21, (index, unitId) => device(unitId, `cw-valve-${pad(index)}`, `${index}#冷却水阀`, "CoolingWaterValve", "modulating-valve", { initialPosition: 100 })),
    ...numbered(5, 26, (index, unitId) => device(unitId, `cooling-tower-${pad(index)}`, `${index}#冷却塔`, "CoolingTower", "vfd-tower", {
      ratedPowerKw: 22,
      ratedHeatRejectionKw: 1450,
    })),
    device(31, "chw-supply-temperature", "冷冻水供水温度传感器", "TemperatureSensor", "supply-temperature"),
    device(32, "chw-return-temperature", "冷冻水回水温度传感器", "TemperatureSensor", "return-temperature"),
    device(33, "chw-supply-pressure", "冷冻水供水压力变送器", "PressureSensor", "chilled-water-supply-pressure"),
    device(34, "chw-return-pressure", "冷冻水回水压力变送器", "PressureSensor", "chilled-water-return-pressure"),
    device(35, "chw-differential-pressure", "冷冻水供回水压差变送器", "DifferentialPressureSensor", "chilled-water-differential-pressure"),
    device(36, "chw-flow-meter", "冷冻水总管流量计", "FlowMeter", "chilled-water-flow"),
    device(37, "cw-supply-temperature", "冷却水供水温度传感器", "TemperatureSensor", "cooling-water-supply-temperature"),
    device(38, "cw-return-temperature", "冷却水回水温度传感器", "TemperatureSensor", "cooling-water-return-temperature"),
    device(39, "cw-supply-pressure", "冷却水供水压力变送器", "PressureSensor", "cooling-water-supply-pressure"),
    device(40, "cw-return-pressure", "冷却水回水压力变送器", "PressureSensor", "cooling-water-return-pressure"),
    device(41, "cw-differential-pressure", "冷却水供回水压差变送器", "DifferentialPressureSensor", "cooling-water-differential-pressure"),
    device(42, "cw-flow-meter", "冷却水总管流量计", "FlowMeter", "cooling-water-flow"),
    device(43, "cooling-demand-meter", "末端冷负荷计量", "CoolingDemandMeter", "cooling-demand"),
    device(44, "cooling-supply-meter", "当前制冷量计量", "CoolingSupplyMeter", "cooling-supply"),
    device(45, "station-electric-meter", "制冷站总电表", "ElectricMeter", "electric-meter"),
    device(46, "outdoor-wet-bulb", "室外干湿球传感器", "WeatherSensor", "outdoor-wet-bulb"),
    device(47, "process-quality", "过程数据质量", "QualityIndicator", "data-quality"),
    device(48, "capability-availability", "设备能力可用性", "AvailabilityIndicator", "capability-availability"),
  ]),
};

const ventilation = {
  schemaVersion: "1.0.0",
  domain: "ventilation",
  station: { id: "virtual-ventilation-station-demo-001", name: "工业厂房通风示范虚拟 PLC", timezone: "Asia/Shanghai" },
  protocols: protocol("通风示范站-虚拟PLC-ModbusTCP", 15025),
  runtime: { ratedStationFlowM3H: 120000, initialDuctPressurePa: 500, initialAirQualityPpm: 800, tickSeconds: 1 },
  loadProfile: { baseDemand: 90000, waveDemand: 15000, minimumDemand: 40000, maximumDemand: 140000, periodSeconds: 720 },
  devices: stationPlcDevices([
    ...numbered(4, 1, (index, unitId) => device(unitId, `supply-fan-${pad(index)}`, `${index}#送风机`, "SupplyFan", "vfd-fan", { ratedPowerKw: 55, ratedFlow: 30000, ratedPressure: 650 })),
    ...numbered(4, 5, (index, unitId) => device(unitId, `exhaust-fan-${pad(index)}`, `${index}#排风机`, "ExhaustFan", "vfd-fan", { ratedPowerKw: 45, ratedFlow: 28000, ratedPressure: 550 })),
    ...numbered(8, 9, (index, unitId) => device(unitId, `air-damper-${pad(index)}`, `${index}#区域风阀`, "AirDamper", "modulating-damper", { initialPosition: 70 })),
    ...numbered(4, 17, (index, unitId) => device(unitId, `zone-air-quality-${pad(index)}`, `${index}#区域空气品质传感器`, "AirQualitySensor", "air-quality")),
    device(21, "duct-pressure-main", "主送风管静压变送器", "DuctPressureSensor", "duct-pressure"),
    device(22, "supply-air-flow-main", "送风总管流量计", "AirFlowMeter", "supply-air-flow"),
    device(23, "exhaust-air-flow-main", "排风总管流量计", "AirFlowMeter", "exhaust-air-flow"),
    device(24, "outdoor-weather", "室外温湿度传感器", "WeatherSensor", "weather"),
    device(25, "station-electric-meter", "通风系统总电表", "ElectricMeter", "electric-meter"),
    device(26, "process-quality", "过程数据质量", "QualityIndicator", "data-quality"),
    device(27, "capability-availability", "设备能力可用性", "AvailabilityIndicator", "capability-availability"),
  ]),
};

const circulatingWater = {
  schemaVersion: "1.0.0",
  domain: "circulating-water",
  station: { id: "virtual-pcw-station-demo-001", name: "PCW工艺冷却水示范虚拟 PLC", timezone: "Asia/Shanghai" },
  protocols: protocol("PCW示范站-虚拟PLC-ModbusTCP", 15026),
  runtime: { ratedStationFlowM3H: 1000, initialDifferentialPressureKpa: 200, initialSupplyTemperatureC: 20, initialReturnTemperatureC: 25, tickSeconds: 1 },
  loadProfile: { baseDemand: 3600, waveDemand: 500, minimumDemand: 1200, maximumDemand: 5200, periodSeconds: 900 },
  devices: stationPlcDevices([
    ...numbered(4, 1, (index, unitId) => device(unitId, `pcw-pump-${pad(index)}`, `${index}#PCW循环水泵`, "PcwPump", "vfd-pump", {
      ratedPowerKw: 75,
      ratedFlowM3H: 300,
      ratedDifferentialPressureKpa: 230,
    })),
    ...numbered(2, 5, (index, unitId) => device(unitId, `heat-exchanger-${pad(index)}`, `${index}#板式换热器`, "HeatExchanger", "plate-heat-exchanger", { ratedThermalCapacityKw: 2600 })),
    ...numbered(4, 7, (index, unitId) => device(unitId, `pcw-valve-${pad(index)}`, `${index}#PCW调节阀`, "PcwValve", "modulating-valve", { initialPosition: 85 })),
    device(11, "pcw-buffer-basin", "PCW缓冲水箱", "WaterBasin", "buffer-basin", { volumeM3: 120 }),
    device(12, "water-supply-temperature", "PCW供水温度传感器", "TemperatureSensor", "water-supply-temperature"),
    device(13, "water-return-temperature", "PCW回水温度传感器", "TemperatureSensor", "water-return-temperature"),
    device(14, "water-supply-pressure", "PCW供水压力变送器", "PressureSensor", "water-supply-pressure"),
    device(15, "water-return-pressure", "PCW回水压力变送器", "PressureSensor", "water-return-pressure"),
    device(16, "water-differential-pressure", "PCW供回水压差变送器", "DifferentialPressureSensor", "water-differential-pressure"),
    device(17, "water-flow-main", "PCW总管流量计", "FlowMeter", "water-flow"),
    device(18, "thermal-demand-meter", "工艺换热负荷计量", "ThermalDemandMeter", "thermal-demand"),
    device(19, "thermal-supply-meter", "当前换热量计量", "ThermalSupplyMeter", "thermal-supply"),
    device(20, "conductivity-meter", "PCW电导率仪", "ConductivitySensor", "conductivity"),
    device(21, "station-electric-meter", "PCW站总电表", "ElectricMeter", "electric-meter"),
    device(22, "process-quality", "过程数据质量", "QualityIndicator", "data-quality"),
    device(23, "capability-availability", "设备能力可用性", "AvailabilityIndicator", "capability-availability"),
  ]),
};

const heatPump = {
  schemaVersion: "1.0.0",
  domain: "heat-pump",
  station: { id: "virtual-heat-pump-station-demo-001", name: "水源热泵示范虚拟 PLC", timezone: "Asia/Shanghai" },
  protocols: protocol("热泵示范站-虚拟PLC-ModbusTCP", 15027),
  runtime: {
    initialSourceInletTemperatureC: 13,
    initialSourceOutletTemperatureC: 9,
    initialLoadSupplyTemperatureC: 45,
    initialLoadReturnTemperatureC: 38,
    targetTemperatureC: 45,
    tickSeconds: 1,
  },
  loadProfile: { baseDemand: 2800, waveDemand: 450, minimumDemand: 900, maximumDemand: 4300, periodSeconds: 900 },
  devices: stationPlcDevices([
    ...numbered(4, 1, (index, unitId) => device(unitId, `heat-pump-${pad(index)}`, `${index}#水源热泵机组`, "WaterSourceHeatPump", "water-source", {
      ratedThermalCapacityKw: 1000,
      ratedPowerKw: 250,
      nominalCop: 4,
    })),
    ...numbered(4, 5, (index, unitId) => device(unitId, `source-water-pump-${pad(index)}`, `${index}#源侧循环水泵`, "SourceWaterPump", "vfd-pump", {
      ratedPowerKw: 45,
      ratedFlowM3H: 240,
      ratedDifferentialPressureKpa: 180,
    })),
    ...numbered(4, 9, (index, unitId) => device(unitId, `load-water-pump-${pad(index)}`, `${index}#负荷侧循环水泵`, "LoadWaterPump", "vfd-pump", {
      ratedPowerKw: 55,
      ratedFlowM3H: 220,
      ratedDifferentialPressureKpa: 210,
    })),
    ...numbered(4, 13, (index, unitId) => device(unitId, `source-water-valve-${pad(index)}`, `${index}#源侧电动阀`, "SourceWaterValve", "modulating-valve", { initialPosition: 100 })),
    ...numbered(4, 17, (index, unitId) => device(unitId, `load-water-valve-${pad(index)}`, `${index}#负荷侧电动阀`, "LoadWaterValve", "modulating-valve", { initialPosition: 100 })),
    device(21, "buffer-tank", "负荷侧缓冲水箱", "BufferTank", "buffer-tank", { volumeM3: 80 }),
    device(22, "heat-meter", "负荷侧热量表", "HeatMeter", "thermal-supply"),
    device(23, "source-inlet-temperature", "源侧进水温度传感器", "TemperatureSensor", "source-inlet-temperature"),
    device(24, "source-outlet-temperature", "源侧出水温度传感器", "TemperatureSensor", "source-outlet-temperature"),
    device(25, "source-flow-meter", "源侧总管流量计", "FlowMeter", "source-flow"),
    device(26, "source-differential-pressure", "源侧供回水压差变送器", "DifferentialPressureSensor", "source-differential-pressure"),
    device(27, "load-supply-temperature", "负荷侧供水温度传感器", "TemperatureSensor", "load-supply-temperature"),
    device(28, "load-return-temperature", "负荷侧回水温度传感器", "TemperatureSensor", "load-return-temperature"),
    device(29, "load-flow-meter", "负荷侧总管流量计", "FlowMeter", "load-flow"),
    device(30, "load-differential-pressure", "负荷侧供回水压差变送器", "DifferentialPressureSensor", "load-differential-pressure"),
    device(31, "thermal-demand-meter", "末端供热负荷计量", "ThermalDemandMeter", "thermal-demand"),
    device(32, "outdoor-weather", "室外温湿度传感器", "WeatherSensor", "weather"),
    device(33, "station-electric-meter", "热泵站总电表", "ElectricMeter", "electric-meter"),
    device(34, "process-quality", "过程数据质量", "QualityIndicator", "data-quality"),
    device(35, "capability-availability", "设备能力可用性", "AvailabilityIndicator", "capability-availability"),
  ]),
};

const outputs = [
  ["air-station-pc-demo.sim.json", compressedAir],
  ["refrigeration-station.sim.json", refrigeration],
  ["ventilation-station.sim.json", ventilation],
  ["pcw-station.sim.json", circulatingWater],
  ["heat-pump-station.sim.json", heatPump],
];
const manifest = {
  schemaVersion: "1.0.0",
  stations: [
    { id: "compressed-air", templateId: "compressed-air", name: "轻量空压站示范工程", siteName: "空压站示范区", configPath: "air-station-pc-demo.sim.json", systemSchemeId: "standard" },
    { id: "refrigeration", templateId: "refrigeration", name: "五机制冷站示范工程", siteName: "制冷站示范区", configPath: "refrigeration-station.sim.json", systemSchemeId: "variable-primary" },
    { id: "ventilation", templateId: "ventilation", name: "工业厂房通风示范工程", siteName: "通风示范区", configPath: "ventilation-station.sim.json", systemSchemeId: "standard" },
    { id: "circulating-water", templateId: "circulating-water", name: "PCW工艺冷却水示范工程", siteName: "PCW示范区", configPath: "pcw-station.sim.json", systemSchemeId: "standard" },
    { id: "heat-pump", templateId: "heat-pump", name: "水源热泵示范工程", siteName: "热泵示范区", configPath: "heat-pump-station.sim.json", systemSchemeId: "standard" }
  ]
};

await mkdir(FIXTURE_ROOT, { recursive: true });
for (const [name, value] of outputs) {
  await writeFile(new URL(name, FIXTURE_ROOT), `${JSON.stringify(value, null, 2)}\n`, "utf8");
}
await writeFile(new URL("demo-station-manifest.json", FIXTURE_ROOT), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
process.stdout.write(`Generated ${outputs.length} demo station fixtures and one manifest.\n`);

function pad(value) {
  return String(value).padStart(2, "0");
}

function round(value, digits) {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}
