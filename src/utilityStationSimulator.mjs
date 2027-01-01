import { WATER, deltaT, waterLoop, machineOutput, validateWaterCommand } from "./waterBalance.mjs";
import { TagRegistry } from "./tagRegistry.mjs";
import { clamp, round, stableWave } from "./utils.mjs";

const SUPPORTED_DOMAINS = new Set(["ventilation", "circulating-water", "heat-pump"]);
const MOTOR_TYPES = new Set(["SupplyFan", "ExhaustFan", "PcwPump", "SourceWaterPump", "LoadWaterPump"]);
const VALVE_TYPES = new Set(["AirDamper", "PcwValve", "SourceWaterValve", "LoadWaterValve"]);
const HEAT_PUMP_TYPES = new Set(["WaterSourceHeatPump"]);

export function createUtilityStationSimulator(config) {
  return new UtilityStationSimulator(config);
}

export class UtilityStationSimulator {
  constructor(config) {
    if (!SUPPORTED_DOMAINS.has(config?.domain)) {
      throw utilityError("VPLC_DOMAIN_UNSUPPORTED", `Unsupported utility-station domain: ${config?.domain}`);
    }
    this.config = config;
    this.domain = config.domain;
    this.station = config.station;
    this.protocol = {
      ...(config.protocols?.modbusTcp || {}),
      host: process.env.VPLC_HOST || config.protocols?.modbusTcp?.host || "127.0.0.1",
      port: Number(process.env.VPLC_MODBUS_PORT || config.protocols?.modbusTcp?.port || 15020),
    };
    this.registry = new TagRegistry({
      protocol: this.protocol,
      validateWrite: this.domain === "ventilation" ? undefined : validateWaterCommand,
      onWrite: (tag, value) => this.handleExternalWrite(tag, value),
    });
    this.seconds = 0;
    this.scenarioId = "HOLD";
    this.processQuality = "GOOD";
    this.capabilityAvailability = "AVAILABLE";
    this.process = initialProcess(config);
    this.devices = new Map();
    for (const definition of config.devices || []) {
      const device = createRuntimeDevice(definition);
      this.devices.set(device.id, device);
      this.registerDeviceTags(device);
    }
    this.exchangerCapacity = [...this.devices.values()].reduce((sum, d) =>
      sum + (d.deviceTypeCode === "HeatExchanger" ? Number(d.ratedThermalCapacityKw || 0) : 0), 0);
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

    if (MOTOR_TYPES.has(device.deviceTypeCode)) {
      add(0, "runStatus", "运行状态", { value: 2 });
      add(1, "controlMode", "设备控制模式", { readWrite: "rw", value: 1 });
      add(2, "errorStatus", "故障状态");
      add(3, "motorPower", "有功功率", { unit: "kW", dataType: "f32" });
      add(5, "motorOutputFrequency", "频率反馈", { unit: "Hz", dataType: "f32", readWrite: "rw" });
      add(7, "flowFeedback", device.deviceTypeCode.includes("Fan") ? "风量" : "流量", {
        unit: device.deviceTypeCode.includes("Fan") ? "m3/h" : "m3/h",
        dataType: "f32",
      });
      add(9, device.deviceTypeCode.includes("Fan") ? "ductPressure" : "differentialPressure",
        device.deviceTypeCode.includes("Fan") ? "风管静压" : "水泵压差", {
          unit: device.deviceTypeCode.includes("Fan") ? "Pa" : "kPa",
          dataType: "f32",
        });
      add(31, "startStopCommand", "启停命令", { readWrite: "w", isExtension: true });
      return;
    }

    if (HEAT_PUMP_TYPES.has(device.deviceTypeCode)) {
      add(0, "runStatus", "运行状态", { value: 2 });
      add(1, "controlMode", "设备控制模式", { readWrite: "rw", value: 1 });
      add(2, "errorStatus", "故障状态");
      add(3, "motorPower", "主机功率", { unit: "kW", dataType: "f32" });
      add(5, "thermalOutput", "供热量", { unit: "kW", dataType: "f32" });
      add(7, "currentLoadRate", "当前负载率", { unit: "%", dataType: "f32" });
      add(9, "loadSupplyTemperature", "负荷侧供水温度", { unit: "C", dataType: "f32" });
      add(11, "loadReturnTemperature", "负荷侧回水温度", { unit: "C", dataType: "f32" });
      add(13, "sourceInletTemperature", "源侧进水温度", { unit: "C", dataType: "f32" });
      add(15, "sourceOutletTemperature", "源侧出水温度", { unit: "C", dataType: "f32" });
      add(17, "defrostStatus", "除霜状态");
      add(31, "startStopCommand", "启停命令", { readWrite: "w", isExtension: true });
      add(32, "loadUnloadCommand", "加卸载命令", { readWrite: "w", isExtension: true });
      return;
    }

    if (VALVE_TYPES.has(device.deviceTypeCode)) {
      add(0, "runStatus", device.deviceTypeCode === "AirDamper" ? "风阀开启状态" : "阀门开启状态");
      add(1, "controlMode", "设备控制模式", { readWrite: "rw", value: 1 });
      add(2, "errorStatus", "故障状态");
      add(3, "positionFeedback", device.deviceTypeCode === "AirDamper" ? "风阀开度" : "阀门开度", { unit: "%", dataType: "f32" });
      add(5, "positionCommand", "开度设定", { unit: "%", dataType: "f32", readWrite: "rw" });
      add(31, "openCloseCommand", "开关命令", { readWrite: "w", isExtension: true });
      return;
    }

    registerInstrumentTags(add, device.modelVariant);
  }

  handleExternalWrite(tag, value) {
    const device = this.devices.get(tag.deviceId);
    if (!device) return;
    if (tag.parameterCode === "startStopCommand") this.applyCommand(device.id, Number(value) === 2 ? "stop" : "start");
    if (tag.parameterCode === "loadUnloadCommand") this.applyCommand(device.id, Number(value) === 2 ? "unload" : "load");
    if (tag.parameterCode === "openCloseCommand") this.applyCommand(device.id, Number(value) === 2 ? "close" : "open");
    if (tag.parameterCode === "controlMode") device.controlMode = Number(value) === 0 ? 0 : 1;
    if (tag.parameterCode === "motorOutputFrequency" && MOTOR_TYPES.has(device.deviceTypeCode)) {
      device.frequencyHz = clamp(Number(value), 0, 50);
      device.state = device.frequencyHz > 1 ? "running" : "stopped";
    }
    if (tag.parameterCode === "positionCommand" && VALVE_TYPES.has(device.deviceTypeCode)) {
      device.position = clamp(Number(value), 0, 100);
      device.state = device.position > 0 ? "running" : "stopped";
    }
    if (this.domain !== "ventilation" && ["motorOutputFrequency", "positionCommand"].includes(tag.parameterCode)) {
      this.updateDevices(0);
      this.updateProcess(0);
      this.syncInstrumentTags();
    }
    this.onRuntimeChange?.();
  }

  applyCommand(deviceId, command) {
    const device = this.devices.get(deviceId);
    if (!device) throw utilityError("VPLC_DEVICE_NOT_FOUND", `Unknown device: ${deviceId}`);
    if (command === "start") {
      device.state = HEAT_PUMP_TYPES.has(device.deviceTypeCode)
        ? (device.loaded ? "running-loaded" : "running-unloaded") : "running";
      if (MOTOR_TYPES.has(device.deviceTypeCode)) device.frequencyHz = 50;
    } else if (command === "stop") {
      device.state = "stopped";
      device.loaded = false;
      device.loadRate = 0;
      device.frequencyHz = 0;
    } else if (command === "load" && HEAT_PUMP_TYPES.has(device.deviceTypeCode)) {
      device.state = "running-loaded";
      device.loaded = true;
    } else if (command === "unload" && HEAT_PUMP_TYPES.has(device.deviceTypeCode)) {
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
    if (this.domain === "ventilation") this.syncDeviceTags(device);
    else {
      this.updateDevices(0);
      this.updateProcess(0);
      this.syncInstrumentTags();
    }
    this.onRuntimeChange?.();
    return device;
  }

  setScenario(scenarioId) {
    const allowed = new Set(["normal", "INCREASE", "DECREASE", "HOLD", "BAD", "UNAVAILABLE"]);
    if (!allowed.has(scenarioId)) throw utilityError("VPLC_SCENARIO_UNKNOWN", `Unknown scenario: ${scenarioId}`);
    this.scenarioId = scenarioId;
    this.processQuality = scenarioId === "BAD" ? "BAD" : "GOOD";
    this.capabilityAvailability = scenarioId === "UNAVAILABLE" ? "UNAVAILABLE" : "AVAILABLE";
    const profile = this.config.loadProfile || {};
    const base = Number(profile.baseDemand || 100);
    if (["INCREASE", "BAD", "UNAVAILABLE"].includes(scenarioId)) this.process.demand = base * 1.25;
    else if (scenarioId === "DECREASE") this.process.demand = base * 0.7;
    else this.process.demand = base;
    this.syncInstrumentTags();
    this.onRuntimeChange?.();
    return this.getState();
  }

  tick(seconds = 1) {
    const elapsed = Math.max(1, Number(seconds) || 1);
    this.seconds += elapsed;
    this.updateDemand();
    this.updateDevices(elapsed);
    this.updateProcess(elapsed);
    this.process.electricityKwh += this.process.totalPowerKw * elapsed / 3600;
    if (this.domain === "ventilation") this.process.electricityKwh = round(this.process.electricityKwh, 4);
    this.syncInstrumentTags();
    return this.getState();
  }

  updateDemand() {
    const profile = this.config.loadProfile || {};
    const base = Number(profile.baseDemand || 100);
    const wave = Number(profile.waveDemand || base * 0.1) * stableWave(this.seconds, Number(profile.periodSeconds || 900), 0.35);
    const scenarioDelta = this.scenarioId === "INCREASE" ? base * 0.25 : this.scenarioId === "DECREASE" ? -base * 0.3 : 0;
    this.process.demand = round(clamp(base + wave + scenarioDelta, Number(profile.minimumDemand || 0), Number(profile.maximumDemand || base * 2)), 2);
  }

  updateDevices(elapsed) {
    let totalPower = 0;
    let supplyAirFlow = 0;
    let exhaustAirFlow = 0;
    let thermalSupply = 0;
    const valvePositions = [];
    const devices = [...this.devices.values()];
    const p = this.process;
    if (this.domain === "circulating-water") {
      p.waterFlowM3H = waterLoop(devices, "Pcw").flow;
    } else if (this.domain === "heat-pump") {
      const units = devices.filter(d => HEAT_PUMP_TYPES.has(d.deviceTypeCode));
      const source = waterLoop(devices, "SourceWater", units);
      const load = waterLoop(devices, "LoadWater", units);
      p.sourceFlowM3H = source.flow;
      p.loadFlowM3H = load.flow;
      const target = clamp(55 + (p.targetTemperatureC - p.loadSupplyTemperatureC) * 12, 25, 100);
      // Source 13–9 C, load 38–45 C. Only productive compressor work enters the heat balance.
      this.extractedKw = 0;
      for (const d of units) {
        const cop = Number(d.nominalCop) > 1 ? Number(d.nominalCop) : 4;
        d.sourceFlow = source.branch(d);
        d.loadFlow = load.branch(d);
        const limit = Math.min(WATER * d.loadFlow * 7, WATER * d.sourceFlow * 4 / (1 - 1 / cop));
        d.thermalOutputKw = machineOutput(d, Number(d.ratedThermalCapacityKw || 0), cop, target, limit, 18, 0.15, elapsed);
        d.extractedKw = d.thermalOutputKw * (1 - 1 / cop);
        this.extractedKw += d.extractedKw;
        thermalSupply += d.thermalOutputKw;
        totalPower += d.motorPowerKw;
      }
    }
    for (const device of this.devices.values()) {
      if (device.faultLatched) stopDevice(device);
      if (MOTOR_TYPES.has(device.deviceTypeCode)) {
        const running = device.state === "running";
        const ratio = running ? clamp(device.frequencyHz / 50, 0, 1) : 0;
        if (this.domain === "ventilation") device.flow = round(Number(device.ratedFlow || device.ratedFlowM3H || 0) * ratio, 2);
        device.differentialPressure = round(Number(device.ratedPressure || device.ratedDifferentialPressureKpa || 0) * ratio ** 2, 2);
        device.motorPowerKw = running ? round(Number(device.ratedPowerKw || 0) * Math.max(0.12, ratio ** 3), 2) : 0;
        totalPower += device.motorPowerKw;
        if (device.deviceTypeCode === "SupplyFan") supplyAirFlow += device.flow;
        if (device.deviceTypeCode === "ExhaustFan") exhaustAirFlow += device.flow;
      } else if (device.deviceTypeCode === "AirDamper") {
        valvePositions.push(device.position);
      }
      this.syncDeviceTags(device);
    }
    const opening = positions => positions.length ? positions.reduce((sum, value) => sum + value, 0) / positions.length / 100 : 1;
    const valveFactor = opening(valvePositions);
    this.process.supplyAirFlowM3H = round(supplyAirFlow * valveFactor, 2);
    this.process.exhaustAirFlowM3H = round(exhaustAirFlow * valveFactor, 2);
    this.process.totalPowerKw = this.domain === "ventilation" ? round(totalPower, 2) : totalPower;
    p.supply = this.domain === "ventilation" ? p.supplyAirFlowM3H
      : this.domain === "circulating-water" ? p.waterFlowM3H : round(thermalSupply, 4);
  }

  updateProcess(elapsed) {
    if (this.domain === "ventilation") {
      const ratedFlow = Math.max(1, Number(this.config.runtime?.ratedStationFlowM3H || 120000));
      const flowRatio = this.process.supplyAirFlowM3H / ratedFlow;
      this.process.ductPressurePa = round(clamp(120 + 520 * flowRatio ** 2, 0, 900), 2);
      this.process.airQualityPpm = round(clamp(1050 + this.process.demand * 0.01 - this.process.supplyAirFlowM3H / 450, 450, 1800), 2);
      this.process.outdoorTemperatureC = round(29 + 2 * stableWave(this.seconds, 1800, 0.2), 2);
      this.process.outdoorHumidityPercent = round(68 + 8 * stableWave(this.seconds, 2100, 0.6), 2);
      return;
    }
    if (this.domain === "circulating-water") {
      const ratedFlow = Math.max(1, Number(this.config.runtime?.ratedStationFlowM3H || 1000));
      const ratio = this.process.waterFlowM3H / ratedFlow;
      this.process.differentialPressureKpa = round(clamp(20 + 210 * ratio ** 2, 0, 350), 2);
      this.process.thermalDemandKw = this.process.demand;
      const p = this.process;
      const design = this.config.runtime?.initialSupplyTemperatureC ?? 20;
      // Use the existing 5% reserve only to recover accumulated heat.
      const recovery = Math.min(p.demand * 0.05, Math.max(0, p.supplyTemperatureC - design) * 4_000_000 / Math.max(1, elapsed));
      p.thermalSupplyKw = Math.min(p.demand + recovery, p.waterFlowM3H * WATER * 5, this.exchangerCapacity);
      p.supplyTemperatureC = clamp(p.supplyTemperatureC + (p.demand - p.thermalSupplyKw) * elapsed / 4_000_000, 15, 35);
      p.returnTemperatureC = p.supplyTemperatureC + deltaT(p.thermalSupplyKw, p.waterFlowM3H);
      this.process.conductivityUsCm = round(650 + 30 * stableWave(this.seconds, 2400, 0.5), 2);
      return;
    }
    this.process.thermalDemandKw = this.process.demand;
    this.process.thermalSupplyKw = this.process.supply;
    const imbalance = this.process.thermalDemandKw - this.process.thermalSupplyKw;
    this.process.loadSupplyTemperatureC = clamp(this.process.loadSupplyTemperatureC - imbalance * elapsed / 2_500_000, 30, 60);
    this.process.loadReturnTemperatureC = this.process.loadSupplyTemperatureC - deltaT(this.process.thermalSupplyKw, this.process.loadFlowM3H);
    this.process.sourceInletTemperatureC = round(13 + 1.5 * stableWave(this.seconds, 1800, 0.15), 3);
    this.process.sourceOutletTemperatureC = this.process.sourceInletTemperatureC - deltaT(this.extractedKw, this.process.sourceFlowM3H);
    this.process.loadDifferentialPressureKpa = round(clamp(20 + this.process.loadFlowM3H / 5, 0, 240), 2);
    this.process.sourceDifferentialPressureKpa = round(clamp(18 + this.process.sourceFlowM3H / 6, 0, 220), 2);
    this.process.outdoorTemperatureC = round(6 + 3 * stableWave(this.seconds, 2400, 0.4), 2);
    this.process.outdoorHumidityPercent = round(72 + 8 * stableWave(this.seconds, 2100, 0.7), 2);
  }

  syncDeviceTags(device) {
    this.registry.setCodeValue(device.id, "runStatus", device.state === "stopped" ? 2 : device.state === "fault" ? 0 : device.loaded ? 3 : 1);
    this.registry.setCodeValue(device.id, "controlMode", device.controlMode);
    this.registry.setCodeValue(device.id, "errorStatus", device.state === "fault" ? 1 : 0);
    this.registry.setCodeValue(device.id, "motorPower", device.motorPowerKw);
    this.registry.setCodeValue(device.id, "motorOutputFrequency", device.frequencyHz);
    this.registry.setCodeValue(device.id, "flowFeedback", device.flow);
    this.registry.setCodeValue(device.id, "differentialPressure", device.differentialPressure);
    this.registry.setCodeValue(device.id, "ductPressure", device.differentialPressure);
    this.registry.setCodeValue(device.id, "thermalOutput", device.thermalOutputKw);
    this.registry.setCodeValue(device.id, "currentLoadRate", device.loadRate);
    this.registry.setCodeValue(device.id, "defrostStatus", 0);
    this.registry.setCodeValue(device.id, "positionFeedback", device.position);
    this.registry.setCodeValue(device.id, "positionCommand", device.position);
  }

  syncInstrumentTags() {
    for (const device of this.devices.values()) {
      const values = instrumentValues(this.process, this.seconds);
      if (device.deviceTypeCode === "HeatExchanger") {
        const share = this.exchangerCapacity ? device.ratedThermalCapacityKw / this.exchangerCapacity : 0;
        values.waterFlow *= share;
        values.thermalSupply *= share;
      } else if (HEAT_PUMP_TYPES.has(device.deviceTypeCode)) {
        values.loadSupplyTemperature = values.loadReturnTemperature + deltaT(device.thermalOutputKw, device.loadFlow);
        values.sourceOutletTemperature = values.sourceInletTemperature - deltaT(device.extractedKw, device.sourceFlow);
      }
      for (const [code, value] of Object.entries(values)) this.registry.setCodeValue(device.id, code, value);
      this.registry.setCodeValue(device.id, "dataQuality", this.processQuality === "GOOD" ? 1 : 0);
      this.registry.setCodeValue(device.id, "capabilityAvailability", this.capabilityAvailability === "AVAILABLE" ? 1 : 0);
    }
  }

  readRegisters(unitId, address, quantity) { return this.registry.readRegisters(unitId, address, quantity); }
  writeRegisters(unitId, address, values) { return this.registry.writeRegisters(unitId, address, values); }
  getTags(filters) { return this.registry.listTags(filters); }
  getTag(id) {
    const tag = this.registry.getTag(id);
    if (!tag) throw utilityError("VPLC_TAG_NOT_FOUND", `Unknown tag: ${id}`);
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
      ratedWaterFlowM3H: device.ratedFlowM3H ?? device.ratedFlow ?? "",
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
      fault: device.state === "fault",
      frequencyHz: round(device.frequencyHz, 2),
      position: round(device.position, 2),
      loadRate: round(device.loadRate, 2),
      motorPowerKw: round(device.motorPowerKw, 2),
      lastCommand: device.lastCommand,
    }));
    return {
      domain: this.domain,
      station: this.station,
      scenarioId: this.scenarioId,
      seconds: this.seconds,
      process: { ...this.process, quality: this.processQuality, capabilityAvailability: this.capabilityAvailability },
      summary: {
        deviceCount: devices.length,
        tagCount: this.registry.listTags().length,
        runningEquipment: devices.filter((device) => device.state !== "stopped" && device.state !== "fault").length,
      },
      devices,
      events: this.registry.events.slice(-80),
    };
  }

  exportSnapshot() {
    return {
      schemaVersion: "utility-runtime/1",
      domain: this.domain,
      stationId: this.station.id,
      seconds: this.seconds,
      scenarioId: this.scenarioId,
      processQuality: this.processQuality,
      capabilityAvailability: this.capabilityAvailability,
      process: { ...this.process },
      devices: [...this.devices.values()].map((device) => Object.fromEntries(
        ["id", ...RUNTIME_FIELDS].map((key) => [key, device[key]]),
      )),
    };
  }

  restoreSnapshot(snapshot) {
    const invalid = () => utilityError("VPLC_SNAPSHOT_INVALID", "Snapshot does not match this utility station or contains invalid runtime data");
    if (snapshot?.schemaVersion !== "utility-runtime/1" || snapshot.domain !== this.domain || snapshot.stationId !== this.station.id
      || !Number.isFinite(snapshot.seconds) || snapshot.seconds < 0
      || !["normal", "INCREASE", "DECREASE", "HOLD", "BAD", "UNAVAILABLE"].includes(snapshot.scenarioId)
      || !["GOOD", "BAD"].includes(snapshot.processQuality)
      || !["AVAILABLE", "UNAVAILABLE"].includes(snapshot.capabilityAvailability)
      || !Array.isArray(snapshot.devices) || snapshot.devices.length !== this.devices.size
      || new Set(snapshot.devices.map((device) => device?.id)).size !== this.devices.size
      || !Object.keys(this.process).every((key) => Number.isFinite(snapshot.process?.[key]))) throw invalid();
    for (const saved of snapshot.devices) {
      if (!saved || !this.devices.has(saved.id)
        || !["stopped", "running", "running-unloaded", "running-loaded", "fault"].includes(saved.state)
        || typeof saved.loaded !== "boolean" || typeof saved.faultActive !== "boolean" || typeof saved.faultLatched !== "boolean"
        || (saved.faultActive && !saved.faultLatched) || (saved.state === "fault" && !saved.faultLatched)
        || typeof saved.lastCommand !== "string"
        || !RUNTIME_FIELDS.filter((key) => !["state", "loaded", "faultActive", "faultLatched", "lastCommand"].includes(key))
          .every((key) => Number.isFinite(saved[key]))) throw invalid();
    }
    this.seconds = snapshot.seconds;
    this.scenarioId = snapshot.scenarioId;
    this.processQuality = snapshot.processQuality;
    this.capabilityAvailability = snapshot.capabilityAvailability;
    this.process = Object.fromEntries(Object.keys(this.process).map((key) => [key, snapshot.process[key]]));
    for (const saved of snapshot.devices) {
      const device = this.devices.get(saved.id);
      for (const key of RUNTIME_FIELDS) device[key] = saved[key];
      if (device.faultLatched) stopDevice(device);
      if (this.domain === "ventilation") this.syncDeviceTags(device);
    }
    if (this.domain !== "ventilation") {
      this.updateDevices(0);
      this.updateProcess(0);
    }
    this.syncInstrumentTags();
    this.onRuntimeChange?.();
    return this.getState();
  }
}

const RUNTIME_FIELDS = ["state", "loaded", "controlMode", "loadRate", "thermalOutputKw", "motorPowerKw", "frequencyHz", "flow", "differentialPressure", "position", "lastCommand", "faultActive", "faultLatched"];

function stopDevice(device) {
  device.state = device.faultLatched ? "fault" : "stopped";
  device.loaded = false;
  for (const key of ["loadRate", "thermalOutputKw", "motorPowerKw", "frequencyHz", "flow", "differentialPressure", "position"]) device[key] = 0;
}

function initialProcess(config) {
  const runtime = config.runtime || {};
  return {
    demand: Number(config.loadProfile?.baseDemand || 100),
    supply: 0,
    totalPowerKw: 0,
    electricityKwh: 0,
    supplyAirFlowM3H: 0,
    exhaustAirFlowM3H: 0,
    ductPressurePa: Number(runtime.initialDuctPressurePa || 500),
    airQualityPpm: Number(runtime.initialAirQualityPpm || 800),
    outdoorTemperatureC: Number(runtime.initialOutdoorTemperatureC || 25),
    outdoorHumidityPercent: Number(runtime.initialOutdoorHumidityPercent || 65),
    waterFlowM3H: 0,
    differentialPressureKpa: Number(runtime.initialDifferentialPressureKpa || 200),
    supplyTemperatureC: Number(runtime.initialSupplyTemperatureC || 20),
    returnTemperatureC: Number(runtime.initialReturnTemperatureC || 25),
    thermalDemandKw: Number(config.loadProfile?.baseDemand || 100),
    thermalSupplyKw: 0,
    conductivityUsCm: Number(runtime.initialConductivityUsCm || 650),
    sourceFlowM3H: 0,
    loadFlowM3H: 0,
    sourceDifferentialPressureKpa: 0,
    loadDifferentialPressureKpa: 0,
    sourceInletTemperatureC: Number(runtime.initialSourceInletTemperatureC || 13),
    sourceOutletTemperatureC: Number(runtime.initialSourceOutletTemperatureC || 9),
    loadSupplyTemperatureC: Number(runtime.initialLoadSupplyTemperatureC || 45),
    loadReturnTemperatureC: Number(runtime.initialLoadReturnTemperatureC || 38),
    targetTemperatureC: Number(runtime.targetTemperatureC || 45),
  };
}

function registerInstrumentTags(add, variant) {
  const definitions = {
    "duct-pressure": [["ductPressure", "主送风管静压", "Pa"]],
    "supply-air-flow": [["supplyAirFlow", "送风总风量", "m3/h"]],
    "exhaust-air-flow": [["exhaustAirFlow", "排风总风量", "m3/h"]],
    "air-quality": [["airQuality", "二氧化碳浓度", "ppm"], ["airTemperature", "区域温度", "C"], ["airHumidity", "区域湿度", "%"]],
    weather: [["outdoorTemperature", "室外温度", "C"], ["outdoorHumidity", "室外湿度", "%"]],
    "water-supply-temperature": [["waterSupplyTemperature", "供水温度", "C"]],
    "water-return-temperature": [["waterReturnTemperature", "回水温度", "C"]],
    "water-supply-pressure": [["waterSupplyPressure", "供水压力", "kPa"]],
    "water-return-pressure": [["waterReturnPressure", "回水压力", "kPa"]],
    "water-differential-pressure": [["waterDifferentialPressure", "供回水压差", "kPa"]],
    "water-flow": [["waterFlow", "总流量", "m3/h"]],
    "plate-heat-exchanger": [
      ["waterSupplyTemperature", "换热器一次侧出水温度", "C"],
      ["waterReturnTemperature", "换热器一次侧进水温度", "C"],
      ["waterFlow", "换热器流量", "m3/h"],
      ["thermalSupply", "换热器换热量", "kW"],
    ],
    "buffer-basin": [
      ["waterLevel", "缓冲水箱液位", "%"],
      ["waterSupplyTemperature", "水箱出水温度", "C"],
    ],
    "buffer-tank": [
      ["waterLevel", "缓冲水箱液位", "%"],
      ["loadSupplyTemperature", "水箱供水温度", "C"],
      ["loadReturnTemperature", "水箱回水温度", "C"],
    ],
    "thermal-demand": [["thermalDemand", "热负荷", "kW"]],
    "thermal-supply": [["thermalSupply", "供热量", "kW"]],
    conductivity: [["conductivity", "电导率", "uS/cm"]],
    "source-inlet-temperature": [["sourceInletTemperature", "源侧进水温度", "C"]],
    "source-outlet-temperature": [["sourceOutletTemperature", "源侧出水温度", "C"]],
    "source-flow": [["sourceFlow", "源侧流量", "m3/h"]],
    "source-differential-pressure": [["sourceDifferentialPressure", "源侧压差", "kPa"]],
    "load-supply-temperature": [["loadSupplyTemperature", "负荷侧供水温度", "C"]],
    "load-return-temperature": [["loadReturnTemperature", "负荷侧回水温度", "C"]],
    "load-flow": [["loadFlow", "负荷侧流量", "m3/h"]],
    "load-differential-pressure": [["loadDifferentialPressure", "负荷侧压差", "kPa"]],
    "electric-meter": [["power", "总功率", "kW"], ["electricity", "总电量", "kWh"]],
    "data-quality": [["dataQuality", "数据质量", ""]],
    "capability-availability": [["capabilityAvailability", "能力可用性", ""]],
  };
  const tags = definitions[variant] || [["runStatus", "运行状态", ""]];
  let offset = 0;
  for (const [code, name, unit] of tags) {
    add(offset, code, name, {
      unit,
      dataType: unit ? "f32" : "u16",
      isExtension: ["dataQuality", "capabilityAvailability", "thermalDemand", "thermalSupply"].includes(code),
    });
    offset += unit ? 2 : 1;
  }
}

function instrumentValues(process, seconds) {
  return {
    ductPressure: process.ductPressurePa,
    supplyAirFlow: process.supplyAirFlowM3H,
    exhaustAirFlow: process.exhaustAirFlowM3H,
    airQuality: process.airQualityPpm,
    airTemperature: process.outdoorTemperatureC + 1,
    airHumidity: process.outdoorHumidityPercent - 5,
    outdoorTemperature: process.outdoorTemperatureC,
    outdoorHumidity: process.outdoorHumidityPercent,
    waterSupplyTemperature: process.supplyTemperatureC,
    waterReturnTemperature: process.returnTemperatureC,
    waterSupplyPressure: 350,
    waterReturnPressure: Math.max(0, 350 - process.differentialPressureKpa),
    waterDifferentialPressure: process.differentialPressureKpa,
    waterFlow: process.waterFlowM3H,
    thermalDemand: process.thermalDemandKw,
    thermalSupply: process.thermalSupplyKw,
    waterLevel: 75 + 3 * stableWave(seconds, 1800, 0.25),
    conductivity: process.conductivityUsCm,
    sourceInletTemperature: process.sourceInletTemperatureC,
    sourceOutletTemperature: process.sourceOutletTemperatureC,
    sourceFlow: process.sourceFlowM3H,
    sourceDifferentialPressure: process.sourceDifferentialPressureKpa,
    loadSupplyTemperature: process.loadSupplyTemperatureC,
    loadReturnTemperature: process.loadReturnTemperatureC,
    loadFlow: process.loadFlowM3H,
    loadDifferentialPressure: process.loadDifferentialPressureKpa,
    power: process.totalPowerKw,
    electricity: process.electricityKwh,
  };
}

function createRuntimeDevice(device) {
  return {
    ...device,
    faultActive: false,
    faultLatched: false,
    state: "stopped",
    loaded: false,
    controlMode: 1,
    loadRate: 0,
    thermalOutputKw: 0,
    motorPowerKw: 0,
    frequencyHz: 0,
    flow: 0,
    differentialPressure: 0,
    position: VALVE_TYPES.has(device.deviceTypeCode) ? Number(device.initialPosition ?? 100) : 0,
    lastCommand: "",
  };
}

function utilityError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}
