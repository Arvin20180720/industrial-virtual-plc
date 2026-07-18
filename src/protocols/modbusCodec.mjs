export function handleModbusRequest(buffer, readRegisters, writeRegisters) {
  if (buffer.length < 8) return null;

  const transactionId = buffer.readUInt16BE(0);
  const unitId = buffer.readUInt8(6);
  const functionCode = buffer.readUInt8(7);

  try {
    if ((functionCode === 3 || functionCode === 4) && buffer.length >= 12) {
      const address = buffer.readUInt16BE(8);
      const quantity = buffer.readUInt16BE(10);
      if (quantity < 1 || quantity > 125) return exceptionResponse(transactionId, unitId, functionCode, 3);
      const values = readRegisters(unitId, address, quantity);
      const pdu = Buffer.alloc(2 + values.length * 2);
      pdu.writeUInt8(functionCode, 0);
      pdu.writeUInt8(values.length * 2, 1);
      values.forEach((value, index) => pdu.writeUInt16BE(value & 0xffff, 2 + index * 2));
      return response(transactionId, unitId, pdu);
    }

    if (functionCode === 6 && buffer.length >= 12) {
      const address = buffer.readUInt16BE(8);
      const value = buffer.readUInt16BE(10);
      writeRegisters(unitId, address, [value]);
      return buffer.subarray(0, 12);
    }

    if (functionCode === 16 && buffer.length >= 13) {
      const address = buffer.readUInt16BE(8);
      const quantity = buffer.readUInt16BE(10);
      const byteCount = buffer.readUInt8(12);
      if (byteCount !== quantity * 2 || buffer.length < 13 + byteCount) return exceptionResponse(transactionId, unitId, functionCode, 3);
      const values = [];
      for (let index = 0; index < quantity; index += 1) values.push(buffer.readUInt16BE(13 + index * 2));
      writeRegisters(unitId, address, values);
      const pdu = Buffer.alloc(5);
      pdu.writeUInt8(functionCode, 0);
      pdu.writeUInt16BE(address, 1);
      pdu.writeUInt16BE(quantity, 3);
      return response(transactionId, unitId, pdu);
    }

    return exceptionResponse(transactionId, unitId, functionCode, 1);
  } catch {
    return exceptionResponse(transactionId, unitId, functionCode, 4);
  }
}

function response(transactionId, unitId, pdu) {
  const buffer = Buffer.alloc(7 + pdu.length);
  buffer.writeUInt16BE(transactionId, 0);
  buffer.writeUInt16BE(0, 2);
  buffer.writeUInt16BE(pdu.length + 1, 4);
  buffer.writeUInt8(unitId, 6);
  pdu.copy(buffer, 7);
  return buffer;
}

function exceptionResponse(transactionId, unitId, functionCode, exceptionCode) {
  const pdu = Buffer.from([functionCode | 0x80, exceptionCode]);
  return response(transactionId, unitId, pdu);
}
