import net from "node:net";

export async function readHoldingRegisters({ host = "127.0.0.1", port, unitId, address, quantity }) {
  const request = Buffer.alloc(12);
  request.writeUInt16BE(1, 0);
  request.writeUInt16BE(0, 2);
  request.writeUInt16BE(6, 4);
  request.writeUInt8(unitId, 6);
  request.writeUInt8(3, 7);
  request.writeUInt16BE(address, 8);
  request.writeUInt16BE(quantity, 10);
  const response = await exchange({ host, port, chunks: [request] });
  return decodeReadResponse(response);
}

export async function exchange({ host = "127.0.0.1", port, chunks, timeoutMs = 1000 }) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let pending = Buffer.alloc(0);
    const timeout = setTimeout(() => {
      socket.destroy();
      reject(new Error(`Modbus response timeout at ${host}:${port}`));
    }, timeoutMs);
    socket.once("error", finishReject);
    socket.once("connect", () => {
      for (const chunk of chunks) socket.write(chunk);
    });
    socket.on("data", (chunk) => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      if (pending.length < 7) return;
      const frameLength = 6 + pending.readUInt16BE(4);
      if (pending.length < frameLength) return;
      const frame = pending.subarray(0, frameLength);
      clearTimeout(timeout);
      socket.end();
      resolve(frame);
    });

    function finishReject(error) {
      clearTimeout(timeout);
      reject(error);
    }
  });
}

export function modbusReadRequest({ transactionId = 1, unitId, address, quantity }) {
  const request = Buffer.alloc(12);
  request.writeUInt16BE(transactionId, 0);
  request.writeUInt16BE(0, 2);
  request.writeUInt16BE(6, 4);
  request.writeUInt8(unitId, 6);
  request.writeUInt8(3, 7);
  request.writeUInt16BE(address, 8);
  request.writeUInt16BE(quantity, 10);
  return request;
}

function decodeReadResponse(response) {
  const functionCode = response.readUInt8(7);
  if (functionCode & 0x80) throw new Error(`Modbus exception ${response.readUInt8(8)}`);
  const byteCount = response.readUInt8(8);
  const registers = [];
  for (let offset = 0; offset < byteCount; offset += 2) registers.push(response.readUInt16BE(9 + offset));
  return {
    transactionId: response.readUInt16BE(0),
    unitId: response.readUInt8(6),
    functionCode,
    registers,
  };
}
