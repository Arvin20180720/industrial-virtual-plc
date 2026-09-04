import { createReadStream, createWriteStream } from "node:fs";

import { createDlt645ReadResponse, parseDlt645Request } from "./dlt645Codec.mjs";
import { handleModbusRtuRequest } from "./modbusRtuCodec.mjs";

export function createModbusRtuSerialServer({ path, simulator }) {
  return createSerialServer({
    path,
    minimumFrameLength: 8,
    handle(buffer) {
      const frameLength = modbusRequestLength(buffer);
      if (!frameLength || buffer.length < frameLength) return null;
      const frame = buffer.subarray(0, frameLength);
      const response = handleModbusRtuRequest(frame, {
        readRegisters: (unitId, address, quantity) => simulator.readRegisters(unitId, address, quantity),
        writeRegisters: (unitId, address, values) => simulator.writeRegisters(unitId, address, values),
      });
      return { consumed: frameLength, response };
    },
  });
}

export function createDlt645SerialServer({ path, protocol = "DLT" }) {
  return createSerialServer({
    path,
    minimumFrameLength: 12,
    handle(buffer) {
      const request = parseDlt645Request(buffer);
      if (!request) return null;
      return {
        consumed: request.consumed,
        response: createDlt645ReadResponse(request, { protocol }),
      };
    },
  });
}

function createSerialServer({ path, minimumFrameLength, handle }) {
  let reader = null;
  let writer = null;
  let pending = Buffer.alloc(0);
  let running = false;
  return {
    get path() { return path; },
    get running() { return running; },
    async start() {
      if (running) return;
      reader = createReadStream(path, { flags: "r+" });
      writer = createWriteStream(path, { flags: "r+" });
      reader.on("data", (chunk) => {
        pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
        while (pending.length >= minimumFrameLength) {
          const result = handle(pending);
          if (!result) break;
          if (process.env.VPLC_SERIAL_TRACE === "1") {
            console.log(`[serial:${path}] rx=${pending.subarray(0, result.consumed).toString("hex")} tx=${result.response?.toString("hex") || ""}`);
          }
          pending = pending.subarray(result.consumed);
          if (result.response?.length) writer.write(result.response);
        }
      });
      await Promise.race([
        new Promise((resolve, reject) => {
          reader.once("open", resolve);
          reader.once("error", reject);
        }),
        new Promise((_, reject) => setTimeout(() => reject(new Error(`Serial device open timeout: ${path}`)), 5000)),
      ]);
      running = true;
    },
    async stop() {
      if (!running) return;
      running = false;
      reader?.destroy();
      writer?.end();
      reader = null;
      writer = null;
      pending = Buffer.alloc(0);
    },
  };
}

function modbusRequestLength(buffer) {
  if (buffer.length < 2) return 0;
  if (buffer[1] === 0x03 || buffer[1] === 0x06) return 8;
  if (buffer[1] === 0x10 && buffer.length >= 7) return 9 + buffer[6];
  return 8;
}
