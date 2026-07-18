export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, Number(value) || 0));
}

export function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round((Number(value) || 0) * factor) / factor;
}

export function lower(value) {
  return String(value || "").toLowerCase();
}

export function stableWave(seconds, periodSeconds, phase = 0) {
  return Math.sin((seconds / Math.max(1, periodSeconds)) * Math.PI * 2 + phase);
}

export function hashNumber(text) {
  let hash = 0;
  for (const char of String(text || "")) hash = ((hash << 5) - hash + char.charCodeAt(0)) | 0;
  return Math.abs(hash);
}

export function dataTypeLength(dataType) {
  const type = lower(dataType);
  if (type.includes("64")) return 4;
  if (type.includes("32") || type.includes("float") || type === "f32") return 2;
  return 1;
}

export function encodeRegisters(value, dataType, length = dataTypeLength(dataType)) {
  const type = lower(dataType);
  let registers;

  if (type === "f32" || type.includes("float")) {
    const buffer = Buffer.alloc(4);
    buffer.writeFloatBE(Number(value) || 0, 0);
    registers = [buffer.readUInt16BE(0), buffer.readUInt16BE(2)];
  } else if (type === "u32") {
    const buffer = Buffer.alloc(4);
    buffer.writeUInt32BE(Math.max(0, Math.round(Number(value) || 0)) >>> 0, 0);
    registers = [buffer.readUInt16BE(0), buffer.readUInt16BE(2)];
  } else if (type === "i32" || type === "s32") {
    const buffer = Buffer.alloc(4);
    buffer.writeInt32BE(Math.round(Number(value) || 0), 0);
    registers = [buffer.readUInt16BE(0), buffer.readUInt16BE(2)];
  } else if (type === "i16" || type === "s16") {
    const buffer = Buffer.alloc(2);
    buffer.writeInt16BE(Math.round(Number(value) || 0), 0);
    registers = [buffer.readUInt16BE(0)];
  } else {
    registers = [Math.max(0, Math.round(Number(value) || 0)) & 0xffff];
  }

  while (registers.length < length) registers.push(0);
  return registers.slice(0, length);
}

export function decodeRegisters(registers, dataType) {
  const type = lower(dataType);
  const normalized = [...registers];

  if (type === "f32" || type.includes("float")) {
    while (normalized.length < 2) normalized.push(0);
    const buffer = Buffer.alloc(4);
    buffer.writeUInt16BE(normalized[0] & 0xffff, 0);
    buffer.writeUInt16BE(normalized[1] & 0xffff, 2);
    return round(buffer.readFloatBE(0), 4);
  }

  if (type === "u32") {
    while (normalized.length < 2) normalized.push(0);
    const buffer = Buffer.alloc(4);
    buffer.writeUInt16BE(normalized[0] & 0xffff, 0);
    buffer.writeUInt16BE(normalized[1] & 0xffff, 2);
    return buffer.readUInt32BE(0);
  }

  if (type === "i32" || type === "s32") {
    while (normalized.length < 2) normalized.push(0);
    const buffer = Buffer.alloc(4);
    buffer.writeUInt16BE(normalized[0] & 0xffff, 0);
    buffer.writeUInt16BE(normalized[1] & 0xffff, 2);
    return buffer.readInt32BE(0);
  }

  if (type === "i16" || type === "s16") {
    const buffer = Buffer.alloc(2);
    buffer.writeUInt16BE((normalized[0] || 0) & 0xffff, 0);
    return buffer.readInt16BE(0);
  }

  return (normalized[0] || 0) & 0xffff;
}
