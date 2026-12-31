import net from "node:net";
import { handleModbusRequest } from "./modbusCodec.mjs";

export function createModbusTcpServer({ simulator, host, port }) {
  const sockets = new Set();
  const server = net.createServer((socket) => {
    let pending = Buffer.alloc(0);
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    socket.on("data", (buffer) => {
      pending = pending.length ? Buffer.concat([pending, buffer]) : buffer;
      while (pending.length >= 7) {
        const protocolId = pending.readUInt16BE(2);
        const payloadLength = pending.readUInt16BE(4);
        const frameLength = 6 + payloadLength;
        if (protocolId !== 0 || payloadLength < 2 || frameLength > 260) {
          socket.destroy();
          return;
        }
        if (pending.length < frameLength) return;
        const frame = pending.subarray(0, frameLength);
        pending = pending.subarray(frameLength);
        const response = simulator.handleFrame ? simulator.handleFrame(frame) : handleModbusRequest(
          frame,
          (unitId, address, quantity) => simulator.readRegisters(unitId, address, quantity),
          (unitId, address, values) => simulator.writeRegisters(unitId, address, values),
        );
        if (response) socket.write(response);
      }
    });
  });

  return {
    start,
    stop,
    address: () => server.address(),
  };

  async function start() {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.off("error", reject);
        resolve();
      });
    });
  }

  async function stop() {
    if (!server.listening) return;
    for (const socket of sockets) socket.end();
    await new Promise((resolve) => server.close(resolve));
  }
}
