import { WATER, deltaT, waterLoop, machineOutput, validateWaterCommand } from "./waterBalance.mjs";
import { TagRegistry } from "./tagRegistry.mjs";
import { clamp, round, stableWave } from "./utils.mjs";

const MIN_SUPPLY_C = 3.5;
const CHILLER_TYPES = new Set(["WaterCooledChiller", "AirCooledChiller", "HeatPumpChiller"]);
const AUXILIARY_TYPES = new Set(["ChilledWaterPump", "CoolingWaterPump", "CoolingTower"]);
const VALVE_TYPES = new Set(["ChilledWaterValve", "CoolingWaterValve"]);

export function createRefrigerationStationSimulator(config) {
  return new RefrigerationStationSimulator(config);
}

export class RefrigerationStationSimulator {
  constructor(config) {
    this.config = config;
    this.station = config.station;
    this.protocol = {
      ...(config.protocols?.modbusTcp || {}),
      host: process.env.VPLC_HOST || config.protocols?.modbusTcp?.host || "127.0.0.1",
      port: Number(process.env.VPLC_MODBUS_PORT || config.protocols?.modbusTcp?.port || 15020),
    };
    this.registry = new TagRegistry({
      protocol: this.protocol,
      validateWrite: validateWaterCommand,
      onWrite: (tag, value) => this.handleExternalWrite(tag, value),
    });
    this.seconds = 0;
    this.scenarioId = "HOLD";
    this.processQuality = "GOOD";
    this.capabilityAvailability = "AVAILABLE";
    this.process = {
      supplyTemperatureC: Number(config.runtime?.initialSupplyTemperatureC || 6.5),
      returnTemperatureC: Number(config.runtime?.initialReturnTemperatureC || 12),
      targetTemperatureC: Number(config.runtime?.targetTemperatureC || 6.5),
      demandKw: Number(config.loadProfile?.baseLoadKw || 800),
      supplyKw: 0,
      chilledWaterFlowM3H: 0,
      coolingWaterFlowM3H: 0,
      totalPowerKw: 0,
      electricityKwh: 0,
    };
    this.devices = new Map();
    for (const definition of config.devices || []) {
      const device = createRuntimeDevice(definition);
      this.devices.set(device.id, device);
      this.registerDeviceTags(device);
    }
    this.tick(1);
  }

  registerDeviceTags(device) {
    const common = {
      deviceId: device.id,
      deviceName: device.name,
      deviceTypeCode: device.deviceTypeCode,
      modelVariant: device.modelVariant,
      unitId: device.unitId,
    };
    const base = Number(device.registerBase || 1);
    const add = (offset, parameterCode, parameterName, options = {}) => this.registry.addTag({
      ...common,
      parameterCode,
      parameterName,
      unit: options.unit || "",
      dataType: options.dataType || "u16",
      readWrite: options.readWrite || "r",
      address: base + offset,
      length: options.length,
      isExtension: options.isExtension,
      value: options.value,
      remark: options.remark,
    });

    if (CHILLER_TYPES.has(device.deviceTypeCode)) {
      add(0, "runStatus", "运行状态", { value: 2 });
      add(1, "controlMode", "设备控制模式", { readWrite: "rw", value: 1 });
      add(2, "errorStatus", "故障状态");
      add(3, "motorPower", "主机功率", { unit: "kW", dataType: "f32" });
      add(5, "coolingCapacity", "制冷量", { unit: "kW", dataType: "f32", isExtension: true });
      add(7, "currentLoadRate", "当前负载率", { unit: "%", dataType: "f32" });
      add(9, "chilledWaterSupplyTemperature", "冷冻水供水温度", { unit: "C", dataType: "f32" });
      add(11, "chilledWaterReturnTemperature", "冷冻水回水温度", { unit: "C", dataType: "f32" });
      add(13, "coolingWaterInletTemperature", "冷却水进水温度", { unit: "C", dataType: "f32" });
      add(15, "coolingWaterOutletTemperature", "冷却水出水温度", { unit: "C", dataType: "f32" });
      add(17, "chilledWaterFlow", "冷冻水流量", { unit: "m3/h", dataType: "f32" });
      add(19, "coolingWaterFlow", "冷却水流量", { unit: "m3/h", dataType: "f32" });
      add(21, "evaporatorDifferentialPressure", "蒸发器水侧压差", { unit: "kPa", dataType: "f32" });
      add(23, "condenserDifferentialPressure", "冷凝器水侧压差", { unit: "kPa", dataType: "f32" });
      add(31, "startStopCommand", "启停命令", { readWrite: "w", isExtension: true });
      add(32, "loadUnloadCommand", "加卸载命令", { readWrite: "w", isExtension: true });
      return;
    }

    if (AUXILIARY_TYPES.has(device.deviceTypeCode)) {
      add(0, "runStatus", "运行状态", { value: 2 });
      add(1, "controlMode", "设备控制模式", { readWrite: "rw", value: 1 });
      add(2, "errorStatus", "故障状态");
      add(3, "motorPower", "设备功率", { unit: "kW", dataType: "f32" });
      add(5, "motorOutputFrequency", "输出频率", { unit: "Hz", dataType: "f32", readWrite: "rw", value: 0 });
      if (device.deviceTypeCode === "ChilledWaterPump") {
        add(7, "flowFeedback", "冷冻水流量", { unit: "m3/h", dataType: "f32" });
        add(9, "differentialPressure", "冷冻水泵压差", { unit: "kPa", dataType: "f32" });
      } else if (device.deviceTypeCode === "CoolingWaterPump") {
        add(7, "flowFeedback", "冷却水流量", { unit: "m3/h", dataType: "f32" });
        add(9, "differentialPressure", "冷却水泵压差", { unit: "kPa", dataType: "f32" });
      } else {
        add(7, "coolingWaterInletTemperature", "进塔水温", { unit: "C", dataType: "f32" });
        add(9, "coolingWaterOutletTemperature", "出塔水温", { unit: "C", dataType: "f32" });
      }
      add(31, "startStopCommand", "启停命令", { readWrite: "w", isExtension: true });
      return;
    }

    if (VALVE_TYPES.has(device.deviceTypeCode)) {
      add(0, "runStatus", "阀门开启状态");
      add(1, "controlMode", "设备控制模式", { readWrite: "rw", value: 1 });
      add(2, "errorStatus", "故障状态");
      add(3, "positionFeedback", "阀门开度", { unit: "%", dataType: "f32", value: Number(device.initialPosition ?? 100) });
      add(5, "positionCommand", "开度设定", { unit: "%", dataType: "f32", readWrite: "rw", value: Number(device.initialPosition ?? 100) });
      add(31, "openCloseCommand", "开关命令", { readWrite: "w", isExtension: true });
      return;
    }

    const variant = device.modelVariant;
    if (variant === "supply-temperature") add(0, "chilledWaterSupplyTemperature", "冷冻水供水温度", { unit: "C", dataType: "f32" });
    else if (variant === "return-temperature") add(0, "chilledWaterReturnTemperature", "冷冻水回水温度", { unit: "C", dataType: "f32" });
    else if (variant === "cooling-water-supply-temperature") add(0, "coolingWaterSupplyTemperature", "冷却水供水温度", { unit: "C", dataType: "f32" });
    else if (variant === "cooling-water-return-temperature") add(0, "coolingWaterReturnTemperature", "冷却水回水温度", { unit: "C", dataType: "f32" });
    else if (variant === "chilled-water-supply-pressure") add(0, "chilledWaterSupplyPressure", "冷冻水供水压力", { unit: "kPa", dataType: "f32" });
    else if (variant === "chilled-water-return-pressure") add(0, "chilledWaterReturnPressure", "冷冻水回水压力", { unit: "kPa", dataType: "f32" });
    else if (variant === "chilled-water-differential-pressure") add(0, "chilledWaterDifferentialPressure", "冷冻水供回水压差", { unit: "kPa", dataType: "f32" });
    else if (variant === "cooling-water-supply-pressure") add(0, "coolingWaterSupplyPressure", "冷却水供水压力", { unit: "kPa", dataType: "f32" });
    else if (variant === "cooling-water-return-pressure") add(0, "coolingWaterReturnPressure", "冷却水回水压力", { unit: "kPa", dataType: "f32" });
    else if (variant === "cooling-water-differential-pressure") add(0, "coolingWaterDifferentialPressure", "冷却水供回水压差", { unit: "kPa", dataType: "f32" });
    else if (variant === "cooling-demand") add(0, "coolingDemand", "末端冷负荷", { unit: "kW", dataType: "f32", isExtension: true });
    else if (variant === "cooling-supply") add(0, "coolingSupply", "当前制冷量", { unit: "kW", dataType: "f32", isExtension: true });
    else if (variant === "chilled-water-flow") add(0, "chilledWaterFlow", "冷冻水流量", { unit: "m3/h", dataType: "f32" });
    else if (variant === "cooling-water-flow") add(0, "coolingWaterFlow", "冷却水流量", { unit: "m3/h", dataType: "f32" });
    else if (variant === "outdoor-wet-bulb") {
      add(0, "outdoorDryBulbTemperature", "室外干球温度", { unit: "C", dataType: "f32" });
      add(2, "outdoorRelativeHumidity", "室外相对湿度", { unit: "%", dataType: "f32" });
      add(4, "outdoorWetBulbTemperature", "室外湿球温度", { unit: "C", dataType: "f32" });
    }
    else if (variant === "electric-meter") {
      add(0, "power", "总功率", { unit: "kW", dataType: "f32" });
      add(2, "electricity", "总电量", { unit: "kWh", dataType: "f32" });
    } else if (variant === "data-quality") add(0, "dataQuality", "数据质量", { value: 1, isExtension: true });
    else if (variant === "capability-availability") add(0, "capabilityAvailability", "能力可用性", { value: 1, isExtension: true });
    else add(0, "runStatus", "运行状态");
  }

  handleExternalWrite(tag, value) {
    const device = this.devices.get(tag.deviceId);
    if (!device) return;
    if (tag.parameterCode === "startStopCommand") this.applyCommand(device.id, Number(value) === 2 ? "stop" : "start");
    if (tag.parameterCode === "loadUnloadCommand") this.applyCommand(device.id, Number(value) === 2 ? "unload" : "load");
    if (tag.parameterCode === "controlMode") device.controlMode = Number(value) === 0 ? 0 : 1;
    if (tag.parameterCode === "motorOutputFrequency" && AUXILIARY_TYPES.has(device.deviceTypeCode)) {
      device.frequencyHz = clamp(Number(value), 0, 50);
      device.state = device.frequencyHz > 1 ? "running" : "stopped";
    }
    if (tag.parameterCode === "positionCommand" && VALVE_TYPES.has(device.deviceTypeCode)) {
      device.position = clamp(Number(value), 0, 100);
      device.state = device.position > 0 ? "running" : "stopped";
    }
    if (["motorOutputFrequency", "positionCommand"].includes(tag.parameterCode)) {
      this.updateDevices(0);
      this.syncInstrumentTags();
    }
    if (tag.parameterCode === "openCloseCommand" && VALVE_TYPES.has(device.deviceTypeCode)) {
      this.applyCommand(device.id, Number(value) === 2 ? "close" : "open");
    }
  }

  applyCommand(deviceId, command) {
    const device = this.devices.get(deviceId);
    if (!device) throw vplcError("VPLC_DEVICE_NOT_FOUND", `Unknown device: ${deviceId}`);
    if (command === "start") {
      device.state = CHILLER_TYPES.has(device.deviceTypeCode)
        ? (device.loaded ? "running-loaded" : "running-unloaded") : "running";
      device.frequencyHz = AUXILIARY_TYPES.has(device.deviceTypeCode) ? 50 : device.frequencyHz;
    } else if (command === "stop") {
      device.state = "stopped";
      device.loaded = false;
      device.loadRate = 0;
      device.frequencyHz = 0;
    } else if (command === "load" && CHILLER_TYPES.has(device.deviceTypeCode)) {
      device.state = "running-loaded";
      device.loaded = true;
    } else if (command === "unload" && CHILLER_TYPES.has(device.deviceTypeCode)) {
      if (device.state !== "stopped") device.state = "running-unloaded";
      device.loaded = false;
    } else if (command === "open" && VALVE_TYPES.has(device.deviceTypeCode)) {
      device.state = "running";
      device.position = 100;
    } else if (command === "close" && VALVE_TYPES.has(device.deviceTypeCode)) {
      device.state = "stopped";
      device.position = 0;
    }
    device.lastCommand = command;
    this.registry.recordEvent("device-command", { deviceId, command, state: device.state });
    this.updateDevices(0);
    this.syncInstrumentTags();
    return device;
  }

  setScenario(scenarioId) {
    const allowed = new Set(["normal", "INCREASE", "DECREASE", "HOLD", "BAD", "UNAVAILABLE"]);
    if (!allowed.has(scenarioId)) throw vplcError("VPLC_SCENARIO_UNKNOWN", `Unknown scenario: ${scenarioId}`);
    this.scenarioId = scenarioId;
    this.processQuality = scenarioId === "BAD" ? "BAD" : "GOOD";
    this.capabilityAvailability = scenarioId === "UNAVAILABLE" ? "UNAVAILABLE" : "AVAILABLE";
    if (["INCREASE", "BAD", "UNAVAILABLE"].includes(scenarioId)) {
      this.process.supplyTemperatureC = 8;
      this.process.demandKw = 1000;
    } else if (scenarioId === "DECREASE") {
      this.process.supplyTemperatureC = 5;
      this.process.demandKw = 700;
    } else if (scenarioId === "HOLD") {
      this.process.supplyTemperatureC = 6.5;
      this.process.demandKw = 800;
    }
    this.updateDevices(0);
    this.syncInstrumentTags();
    return this.getState();
  }

  tick(seconds = 1) {
    const elapsed = Math.max(1, Number(seconds) || 1);
    this.seconds += elapsed;
    this.updateLoad();
    this.updateDevices(elapsed);
    this.process.electricityKwh += this.process.totalPowerKw * elapsed / 3600;
    this.syncInstrumentTags();
    return this.getState();
  }

  updateLoad() {
    const profile = this.config.loadProfile || {};
    const base = Number(profile.baseLoadKw || 800);
    const wave = Number(profile.waveLoadKw || 120) * stableWave(this.seconds, Number(profile.periodSeconds || 900), 0.4);
    const delta = this.scenarioId === "INCREASE" ? 320 : this.scenarioId === "DECREASE" ? -280 : 0;
    this.process.demandKw = round(clamp(base + wave + delta, Number(profile.minLoadKw || 200), Number(profile.maxLoadKw || 1600)), 2);
  }

  updateDevices(elapsed) {
    const devices = [...this.devices.values()];
    const units = devices.filter(d => CHILLER_TYPES.has(d.deviceTypeCode));
    const chilled = waterLoop(devices, "ChilledWater", units);
    const cooling = waterLoop(devices, "CoolingWater", units.filter(d => d.deviceTypeCode === "WaterCooledChiller"));
    const p = this.process;
    p.chilledWaterFlowM3H = chilled.flow;
    p.coolingWaterFlowM3H = cooling.flow;
    p.supplyKw = p.totalPowerKw = 0;
    const mass = Number(this.config.runtime?.thermalMassKwhPerC || 180);
    const initialSupply = p.supplyTemperatureC;
    const supplyAt = kw => clamp(initialSupply + (p.demandKw - kw) * elapsed / (3600 * mass), MIN_SUPPLY_C, 15);
    const target = clamp(55 + (p.supplyTemperatureC - p.targetTemperatureC) * 18, 25, 100);
    // Demo design spans: chilled water 6.5–12 C, condenser water 27–32 C.
    const span = (this.config.runtime?.initialReturnTemperatureC ?? 12) - (this.config.runtime?.initialSupplyTemperatureC ?? 6.5);
    for (const d of devices) {
      if (AUXILIARY_TYPES.has(d.deviceTypeCode)) {
        d.motorPowerKw = d.state === "running" ? round(Number(d.ratedPowerKw || 0) * Math.max(0.15, (d.frequencyHz / 50) ** 3), 2) : 0;
      } else if (CHILLER_TYPES.has(d.deviceTypeCode)) {
        const cop = Number(d.nominalCop) > 0 ? Number(d.nominalCop) : 5;
        const waterCooled = d.deviceTypeCode === "WaterCooledChiller";
        d.chilledFlow = chilled.branch(d);
        d.coolingFlow = waterCooled ? cooling.branch(d) : 0;
        const limit = Math.min(WATER * d.chilledFlow * (span > 0 ? span : 5.5),
          waterCooled ? WATER * d.coolingFlow * 5 / (1 + 1 / cop) : Infinity);
        d.coolingCapacityKw = machineOutput(d, Number(d.ratedCoolingCapacityKw || 0), cop, target, limit, 22, 0.12, elapsed);
      }
    }
    // Reducing one branch also lowers the common return temperature. Solve the
    // allowable drop only when a branch would cross the minimum outlet temperature.
    const allowedDrop = kw => supplyAt(kw) + deltaT(kw, chilled.flow) - MIN_SUPPLY_C;
    const requested = units.reduce((sum, d) => sum + d.coolingCapacityKw, 0);
    const maxDrop = Math.max(0, ...units.map(d => deltaT(d.coolingCapacityKw, d.chilledFlow)));
    let drop = Infinity;
    if (maxDrop > allowedDrop(requested)) {
      let low = 0;
      let high = maxDrop;
      for (let i = 0; i < 24; i++) {
        const mid = (low + high) / 2;
        const kw = units.reduce((sum, d) => sum + Math.min(d.coolingCapacityKw, WATER * d.chilledFlow * mid), 0);
        if (mid <= allowedDrop(kw)) low = mid;
        else high = mid;
      }
      drop = low;
    }
    let rejected = 0;
    for (const d of devices) {
      if (CHILLER_TYPES.has(d.deviceTypeCode)) {
        const cop = Number(d.nominalCop) > 0 ? Number(d.nominalCop) : 5;
        const limit = d.chilledFlow > 0 ? WATER * d.chilledFlow * drop : 0;
        if (d.coolingCapacityKw > limit) {
          d.coolingCapacityKw = machineOutput(d, Number(d.ratedCoolingCapacityKw || 0), cop, target, limit, 22, 0.12, 0);
        }
        d.rejectedKw = d.deviceTypeCode === "WaterCooledChiller" ? d.coolingCapacityKw * (1 + 1 / cop) : 0;
        rejected += d.rejectedKw;
        p.supplyKw += d.coolingCapacityKw;
      }
      p.totalPowerKw += d.motorPowerKw;
      this.syncDeviceTags(d);
    }
    p.supplyTemperatureC = supplyAt(p.supplyKw);
    p.returnTemperatureC = p.supplyTemperatureC + deltaT(p.supplyKw, chilled.flow);
    p.supplyKw = round(p.supplyKw, 4);
    p.coolingReturnC = 27 + deltaT(rejected, cooling.flow);
  }

  syncDeviceTags(device) {
    this.registry.setCodeValue(device.id, "runStatus", device.state === "stopped" ? 2 : device.state === "fault" ? 0 : device.loaded ? 3 : 1);
    this.registry.setCodeValue(device.id, "controlMode", device.controlMode);
    this.registry.setCodeValue(device.id, "errorStatus", device.state === "fault" ? 1 : 0);
    this.registry.setCodeValue(device.id, "motorPower", device.motorPowerKw);
    this.registry.setCodeValue(device.id, "coolingCapacity", device.coolingCapacityKw);
    this.registry.setCodeValue(device.id, "currentLoadRate", device.loadRate);
    this.registry.setCodeValue(device.id, "flowFeedback", device.flow ?? 0);
    this.registry.setCodeValue(device.id, "differentialPressure", 180 * (device.frequencyHz / 50) ** 2);
    this.registry.setCodeValue(device.id, "evaporatorDifferentialPressure", 55);
    this.registry.setCodeValue(device.id, "condenserDifferentialPressure", 65);
    this.registry.setCodeValue(device.id, "motorOutputFrequency", device.frequencyHz);
    this.registry.setCodeValue(device.id, "positionFeedback", device.position);
    this.registry.setCodeValue(device.id, "positionCommand", device.position);
    this.registry.setCodeValue(device.id, "startStopCommand", device.state === "stopped" ? 2 : 1);
    this.registry.setCodeValue(device.id, "loadUnloadCommand", device.loaded ? 1 : 2);
  }

  syncInstrumentTags() {
    const p = this.process;
    for (const device of this.devices.values()) {
      const unit = CHILLER_TYPES.has(device.deviceTypeCode);
      const tower = device.deviceTypeCode === "CoolingTower";
      this.registry.setCodeValue(device.id, "chilledWaterSupplyTemperature", unit
        ? p.returnTemperatureC - deltaT(device.coolingCapacityKw, device.chilledFlow) : p.supplyTemperatureC);
      this.registry.setCodeValue(device.id, "chilledWaterReturnTemperature", p.returnTemperatureC);
      this.registry.setCodeValue(device.id, "coolingWaterInletTemperature", tower ? p.coolingReturnC : 27);
      this.registry.setCodeValue(device.id, "coolingWaterOutletTemperature", tower ? 27 : 27 + deltaT(device.rejectedKw, device.coolingFlow));
      this.registry.setCodeValue(device.id, "coolingWaterSupplyTemperature", 27);
      this.registry.setCodeValue(device.id, "coolingWaterReturnTemperature", p.coolingReturnC);
      this.registry.setCodeValue(device.id, "chilledWaterSupplyPressure", 420);
      this.registry.setCodeValue(device.id, "chilledWaterReturnPressure", 220);
      this.registry.setCodeValue(device.id, "chilledWaterDifferentialPressure", 200);
      this.registry.setCodeValue(device.id, "coolingWaterSupplyPressure", 360);
      this.registry.setCodeValue(device.id, "coolingWaterReturnPressure", 210);
      this.registry.setCodeValue(device.id, "coolingWaterDifferentialPressure", 150);
      this.registry.setCodeValue(device.id, "coolingDemand", this.process.demandKw);
      this.registry.setCodeValue(device.id, "coolingSupply", this.process.supplyKw);
      this.registry.setCodeValue(device.id, "chilledWaterFlow", unit ? device.chilledFlow : p.chilledWaterFlowM3H);
      this.registry.setCodeValue(device.id, "coolingWaterFlow", unit ? device.coolingFlow : p.coolingWaterFlowM3H);
      this.registry.setCodeValue(device.id, "power", this.process.totalPowerKw);
      this.registry.setCodeValue(device.id, "electricity", this.process.electricityKwh);
      this.registry.setCodeValue(device.id, "outdoorDryBulbTemperature", 32 + 2 * stableWave(this.seconds, 1800, 0.2));
      this.registry.setCodeValue(device.id, "outdoorRelativeHumidity", 68 + 5 * stableWave(this.seconds, 2200, 0.6));
      this.registry.setCodeValue(device.id, "outdoorWetBulbTemperature", 27 + stableWave(this.seconds, 2000, 0.4));
      this.registry.setCodeValue(device.id, "dataQuality", this.processQuality === "GOOD" ? 1 : 0);
      this.registry.setCodeValue(device.id, "capabilityAvailability", this.capabilityAvailability === "AVAILABLE" ? 1 : 0);
    }
  }

  readRegisters(unitId, address, quantity) { return this.registry.readRegisters(unitId, address, quantity); }
  writeRegisters(unitId, address, values) { return this.registry.writeRegisters(unitId, address, values); }
  getTags(filters) { return this.registry.listTags(filters); }
  getTag(id) {
    const tag = this.registry.getTag(id);
    if (!tag) throw vplcError("VPLC_TAG_NOT_FOUND", `Unknown tag: ${id}`);
    return tag;
  }
  writeTag(id, value) { return this.registry.setValue(id, value, { source: "external" }); }
  getPointTable() { return this.registry.exportPointTable(); }
  getDeviceNameplates() {
    return (this.config.devices || []).map((device) => ({
      deviceName: device.name,
      deviceType: device.deviceTypeCode,
      modelVariant: device.modelVariant || "",
      ratedPowerKw: device.ratedPowerKw ?? "",
      nominalFlowM3Min: "",
      ratedWaterFlowM3H: device.ratedFlowM3H ?? "",
      pairedCompressorId: "",
      remark: "设备铭牌/设计参数，独立于 PLC 实时点表维护。",
    }));
  }
  updateProtocol(patch = {}) {
    this.protocol = { ...this.protocol, ...patch };
    this.registry.updateProtocol(this.protocol);
    return this.protocol;
  }
  getState() {
    const devices = [...this.devices.values()].map((device) => ({
      id: device.id,
      name: device.name,
      deviceTypeCode: device.deviceTypeCode,
      modelVariant: device.modelVariant,
      state: device.state,
      loaded: device.loaded,
      fault: device.state === "fault",
      loadRate: round(device.loadRate, 2),
      coolingCapacityKw: round(device.coolingCapacityKw, 2),
      motorPowerKw: round(device.motorPowerKw, 2),
      lastCommand: device.lastCommand,
    }));
    return {
      domain: "refrigeration",
      station: this.station,
      scenarioId: this.scenarioId,
      seconds: this.seconds,
      process: { ...this.process, quality: this.processQuality, capabilityAvailability: this.capabilityAvailability },
      summary: {
        deviceCount: devices.length,
        tagCount: this.registry.listTags().length,
        chillerCount: devices.filter((device) => CHILLER_TYPES.has(device.deviceTypeCode)).length,
        runningChillers: devices.filter((device) => CHILLER_TYPES.has(device.deviceTypeCode) && device.state !== "stopped").length,
        loadedChillers: devices.filter((device) => CHILLER_TYPES.has(device.deviceTypeCode) && device.loaded).length,
      },
      devices,
      events: this.registry.events.slice(-80),
    };
  }
}

function createRuntimeDevice(device) {
  return {
    ...device,
    state: "stopped",
    loaded: false,
    controlMode: 1,
    loadRate: 0,
    coolingCapacityKw: 0,
    motorPowerKw: 0,
    frequencyHz: 0,
    position: VALVE_TYPES.has(device.deviceTypeCode) ? Number(device.initialPosition ?? 100) : 0,
    lastCommand: "",
  };
}

function vplcError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}
