import { dataTypeLength, decodeRegisters, encodeRegisters, round } from "./utils.mjs";

export class TagRegistry {
  constructor({ protocol, onWrite, validateWrite } = {}) {
    this.validateWrite = validateWrite;
    this.protocol = protocol || {};
    this.onWrite = onWrite || (() => undefined);
    this.tags = new Map();
    this.byDeviceAndCode = new Map();
    this.events = [];
  }

  addTag(definition) {
    const length = Number(definition.length || dataTypeLength(definition.dataType));
    const writable = String(definition.readWrite || "r").includes("w");
    const tag = {
      id: definition.id || `${definition.deviceId}.${definition.parameterCode}`,
      deviceId: definition.deviceId,
      deviceName: definition.deviceName,
      deviceTypeCode: definition.deviceTypeCode,
      modelVariant: definition.modelVariant || "",
      parameterCode: definition.parameterCode,
      parameterName: definition.parameterName || definition.parameterCode,
      value: definition.value ?? 0,
      unit: definition.unit || "",
      dataType: definition.dataType || "u16",
      readWrite: definition.readWrite || "r",
      isExtension: Boolean(definition.isExtension),
      transportSource: definition.transportSource || "modbus",
      semanticSource: definition.semanticSource || "plc",
      formulaVersion: definition.formulaVersion || "",
      sourceRoles: Array.isArray(definition.sourceRoles) ? [...definition.sourceRoles] : [],
      quality: "Good",
      timestamp: new Date().toISOString(),
      modbus: {
        driverName: this.protocol.driverName || "虚拟PLC-ModbusTCP",
        protocol: "ModbusTCP",
        host: this.protocol.host || "127.0.0.1",
        port: Number(this.protocol.port || 15020),
        interfaceCode: this.protocol.interfaceCode || `VPLC-MODBUS-TCP-${this.protocol.port || 15020}`,
        unitId: Number(definition.unitId || 1),
        functionCode: definition.functionCode || "03",
        functionCodeWrite: definition.functionCodeWrite || (writable ? (length > 1 ? "16" : "06") : ""),
        address: Number(definition.address),
        length,
        byteOrder: "BE",
        wordOrder: "AB",
      },
      remark: definition.remark || "",
    };

    this.tags.set(tag.id, tag);
    this.byDeviceAndCode.set(deviceCodeKey(tag.deviceId, tag.parameterCode), tag.id);
    return tag;
  }

  updateProtocol(patch = {}) {
    this.protocol = { ...this.protocol, ...patch };
    for (const tag of this.tags.values()) {
      tag.modbus.driverName = this.protocol.driverName || "虚拟PLC-ModbusTCP";
      tag.modbus.host = this.protocol.host || "127.0.0.1";
      tag.modbus.port = Number(this.protocol.port || 15020);
      tag.modbus.interfaceCode = this.protocol.interfaceCode || `VPLC-MODBUS-TCP-${this.protocol.port || 15020}`;
    }
  }

  getTag(id) {
    return this.tags.get(id);
  }

  getTagByCode(deviceId, parameterCode) {
    return this.tags.get(this.byDeviceAndCode.get(deviceCodeKey(deviceId, parameterCode)));
  }

  listTags(filters = {}) {
    return [...this.tags.values()].filter((tag) => {
      if (filters.deviceId && tag.deviceId !== filters.deviceId) return false;
      if (filters.parameterCode && tag.parameterCode !== filters.parameterCode) return false;
      if (filters.writable != null && tag.readWrite.includes("w") !== filters.writable) return false;
      return true;
    });
  }

  setValue(id, value, options = {}) {
    const tag = this.tags.get(id);
    if (!tag) throw Object.assign(new Error(`Unknown tag: ${id}`), { code: "VPLC_TAG_NOT_FOUND" });
    if (options.source === "external" && !tag.readWrite.includes("w")) {
      throw Object.assign(new Error(`Tag is read-only: ${id}`), { code: "VPLC_TAG_READ_ONLY" });
    }

    if (options.source === "external") this.validateWrite?.(tag, value);
    tag.value = normalizeValue(value, tag.dataType);
    tag.timestamp = new Date().toISOString();
    tag.quality = options.quality || "Good";
    if (options.source === "external") this.onWrite(tag, tag.value);
    return tag;
  }

  setCodeValue(deviceId, parameterCode, value, options = {}) {
    const tag = this.getTagByCode(deviceId, parameterCode);
    if (!tag) return null;
    return this.setValue(tag.id, value, { source: "model", ...options });
  }

  readRegisters(unitId, address, quantity) {
    const values = [];
    for (let offset = 0; offset < Number(quantity || 0); offset += 1) {
      values.push(this.readRegister(unitId, Number(address) + offset));
    }
    this.recordEvent("modbus-read", { unitId, address: Number(address), quantity: Number(quantity) });
    return values;
  }

  writeRegisters(unitId, address, values) {
    const start = Number(address);
    const end = start + values.length;
    // Validate the entire command block before applying its first action.
    if (this.validateWrite) {
      for (const tag of this.tags.values()) {
        const offset = tag.modbus.address - start;
        if (tag.modbus.unitId === Number(unitId) && tag.readWrite.includes("w") && tag.modbus.length === 1
          && offset >= 0 && offset < values.length) this.validateWrite(tag, values[offset]);
      }
    }
    const affected = [];

    for (const tag of this.tags.values()) {
      if (Number(tag.modbus.unitId) !== Number(unitId)) continue;
      if (!tag.readWrite.includes("w")) continue;
      const tagStart = tag.modbus.address;
      const tagEnd = tag.modbus.address + tag.modbus.length;
      if (tagStart < start || tagEnd > end) continue;
      const slice = values.slice(tagStart - start, tagEnd - start);
      this.setValue(tag.id, decodeRegisters(slice, tag.dataType), { source: "external" });
      affected.push(tag.id);
    }

    this.recordEvent("modbus-write", { unitId, address: start, values, affected });
    return affected;
  }

  exportPointTable() {
    return this.listTags().map((tag) => ({
      driverName: tag.modbus.driverName,
      protocol: tag.modbus.protocol,
      host: tag.modbus.host,
      port: tag.modbus.port,
      unitId: tag.modbus.unitId,
      functionCode: tag.modbus.functionCode,
      functionCodeWrite: tag.modbus.functionCodeWrite,
      address: tag.modbus.address,
      length: tag.modbus.length,
      dataType: tag.dataType,
      readWrite: tag.readWrite,
      byteOrder: tag.modbus.byteOrder,
      wordOrder: tag.modbus.wordOrder,
      deviceId: tag.deviceId,
      deviceName: tag.deviceName,
      deviceTypeCode: tag.deviceTypeCode,
      modelVariant: tag.modelVariant,
      parameterName: tag.parameterName,
      parameterCode: tag.parameterCode,
      unit: tag.unit,
      isExtension: tag.isExtension,
      transportSource: tag.transportSource,
      semanticSource: tag.semanticSource,
      formulaVersion: tag.formulaVersion,
      sourceRoles: tag.sourceRoles,
      remark: tag.remark,
    }));
  }

  recordEvent(type, payload) {
    const event = { id: `${Date.now()}-${this.events.length + 1}`, type, at: new Date().toISOString(), ...payload };
    this.events.push(event);
    if (this.events.length > 500) this.events.splice(0, this.events.length - 500);
    return event;
  }

  readRegister(unitId, address) {
    for (const tag of this.tags.values()) {
      if (Number(tag.modbus.unitId) !== Number(unitId)) continue;
      const start = tag.modbus.address;
      const end = start + tag.modbus.length;
      if (address < start || address >= end) continue;
      return encodeRegisters(tag.value, tag.dataType, tag.modbus.length)[address - start] || 0;
    }
    return 0;
  }
}

export function pointTableToCsv(rows) {
  const headers = [
    "driverName",
    "protocol",
    "host",
    "port",
    "unitId",
    "functionCode",
    "functionCodeWrite",
    "address",
    "length",
    "dataType",
    "readWrite",
    "byteOrder",
    "wordOrder",
    "deviceId",
    "deviceName",
    "deviceTypeCode",
    "modelVariant",
    "parameterName",
    "parameterCode",
    "unit",
    "isExtension",
    "transportSource",
    "semanticSource",
    "formulaVersion",
    "sourceRoles",
    "remark",
  ];

  return [
    headers.join(","),
    ...rows.map((row) => headers.map((header) => csvCell(row[header])).join(",")),
  ].join("\n");
}

export function pointTableToPcImportCsv(rows) {
  const headers = [
    "点位名称",
    "点位标识",
    "读写",
    "数据类型",
    "从站",
    "读功能码",
    "写功能码",
    "地址",
    "长度",
    "单位",
    "设备名称",
    "设备类型",
    "备注",
  ];
  const pcRows = pointTableToPcImportRows(rows);
  for (const row of rows) for (const key of Object.keys(row.pcFields || {})) {
    if (!headers.includes(key)) headers.push(key);
  }

  return [
    headers.join(","),
    ...pcRows.map((row) => headers.map((header) => csvCell(row[header])).join(",")),
  ].join("\n");
}

export function pointTableToPcImportRows(rows) {
  return rows.map((row) => ({
    点位名称: row.parameterName,
    点位标识: row.pcCode || `VPLC_U${row.unitId}_${String(row.address).padStart(4, "0")}`,
    读写: readWriteLabel(row.readWrite),
    数据类型: ["01","02"].includes(String(row.functionCode).padStart(2, "0")) ? "bool" : pcDataType(row.dataType),
    从站: row.unitId,
    功能码: row.readWrite?.includes("w") ? row.functionCodeWrite || row.functionCode : row.functionCode,
    读功能码: row.functionCode,
    写功能码: String(row.readWrite || "").toLowerCase().includes("w") ? row.functionCodeWrite : "",
    地址: row.address,
    长度: row.length,
    单位: row.unit,
    设备名称: row.deviceName,
    设备类型: row.deviceTypeCode,
    备注: row.remark,
    ...row.pcFields,
  }));
}

function deviceCodeKey(deviceId, parameterCode) {
  return `${deviceId}::${parameterCode}`;
}

function normalizeValue(value, dataType) {
  if (String(dataType || "").toLowerCase().startsWith("u") || String(dataType || "").toLowerCase().startsWith("i")) {
    return Math.round(Number(value) || 0);
  }
  return round(Number(value) || 0, 4);
}

function csvCell(value) {
  const text = String(value ?? "");
  if (!/[",\n]/.test(text)) return text;
  return `"${text.replaceAll('"', '""')}"`;
}

function readWriteLabel(value) {
  const normalized = String(value || "r").toLowerCase();
  if (normalized === "rw") return "读写";
  if (normalized === "w") return "写";
  return "读";
}

function pcDataType(value) {
  const normalized = String(value || "").toLowerCase();
  if (normalized === "f32") return "float32";
  if (normalized === "f64") return "float64";
  if (normalized === "u16") return "uint16";
  if (normalized === "i16" || normalized === "s16") return "int16";
  if (normalized === "u32") return "uint32";
  if (normalized === "i32" || normalized === "s32") return "int32";
  return value || "";
}
