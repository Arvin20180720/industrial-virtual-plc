export function modbusRtuCrc(buffer) {
  let crc = 0xffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
    }
  }
  return crc & 0xffff;
}

export function appendModbusRtuCrc(payload) {
  const crc = modbusRtuCrc(payload);
  return Buffer.concat([payload, Buffer.from([crc & 0xff, (crc >>> 8) & 0xff])]);
}

export function verifyModbusRtuFrame(frame) {
  if (!Buffer.isBuffer(frame) || frame.length < 4) return false;
  const expected = frame.readUInt16LE(frame.length - 2);
  return modbusRtuCrc(frame.subarray(0, -2)) === expected;
}

export function handleModbusRtuRequest(frame, {
  readRegisters = (_unitId, address, quantity) => Array.from({ length: quantity }, (_, index) => address + index + 1),
  writeRegisters = () => undefined,
} = {}) {
  if (!verifyModbusRtuFrame(frame)) return null;
  const unitId = frame[0];
  const functionCode = frame[1];
  if (functionCode === 0x03 && frame.length === 8) {
    const address = frame.readUInt16BE(2);
    const quantity = frame.readUInt16BE(4);
    if (quantity < 1 || quantity > 125) return exception(unitId, functionCode, 0x03);
    const values = readRegisters(unitId, address, quantity);
    const payload = Buffer.alloc(3 + quantity * 2);
    payload[0] = unitId;
    payload[1] = functionCode;
    payload[2] = quantity * 2;
    values.forEach((value, index) => payload.writeUInt16BE(Number(value) & 0xffff, 3 + index * 2));
    return appendModbusRtuCrc(payload);
  }
  if (functionCode === 0x06 && frame.length === 8) {
    const address = frame.readUInt16BE(2);
    const value = frame.readUInt16BE(4);
    writeRegisters(unitId, address, [value]);
    return Buffer.from(frame);
  }
  if (functionCode === 0x10 && frame.length >= 9) {
    const address = frame.readUInt16BE(2);
    const quantity = frame.readUInt16BE(4);
    const byteCount = frame[6];
    if (quantity < 1 || quantity > 123 || byteCount !== quantity * 2 || frame.length !== 9 + byteCount) {
      return exception(unitId, functionCode, 0x03);
    }
    const values = Array.from({ length: quantity }, (_, index) => frame.readUInt16BE(7 + index * 2));
    writeRegisters(unitId, address, values);
    const payload = Buffer.alloc(6);
    payload[0] = unitId;
    payload[1] = functionCode;
    payload.writeUInt16BE(address, 2);
    payload.writeUInt16BE(quantity, 4);
    return appendModbusRtuCrc(payload);
  }
  return exception(unitId, functionCode, 0x01);
}

function exception(unitId, functionCode, code) {
  return appendModbusRtuCrc(Buffer.from([unitId, functionCode | 0x80, code]));
}
