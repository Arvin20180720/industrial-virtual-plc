import assert from "node:assert/strict";
import test from "node:test";

import { appendModbusRtuCrc, handleModbusRtuRequest, verifyModbusRtuFrame } from "../src/protocols/modbusRtuCodec.mjs";
import { createDlt645ReadResponse, parseDlt645Request } from "../src/protocols/dlt645Codec.mjs";

test("Modbus RTU reads and writes through a valid CRC frame", () => {
  const request = appendModbusRtuCrc(Buffer.from([1, 3, 0, 10, 0, 2]));
  const response = handleModbusRtuRequest(request, {
    readRegisters: () => [0x1234, 0x5678],
  });
  assert.equal(verifyModbusRtuFrame(response), true);
  assert.deepEqual([...response.subarray(0, -2)], [1, 3, 4, 0x12, 0x34, 0x56, 0x78]);

  let written = null;
  const writeRequest = appendModbusRtuCrc(Buffer.from([1, 6, 0, 10, 0, 99]));
  const writeResponse = handleModbusRtuRequest(writeRequest, {
    writeRegisters: (_unitId, address, values) => { written = { address, values }; },
  });
  assert.deepEqual(written, { address: 10, values: [99] });
  assert.deepEqual(writeResponse, writeRequest);
});

for (const [protocol, identifier] of [
  ["DLT", Buffer.from([0x00, 0x00, 0x01, 0x00])],
  ["DLT97", Buffer.from([0x10, 0x90])],
]) {
  test(`${protocol} request receives a checksummed read response`, () => {
    const request = buildDltRequest(protocol === "DLT97" ? 0x01 : 0x11, identifier);
    const parsed = parseDlt645Request(request);
    assert.ok(parsed);
    assert.deepEqual(parsed.data, identifier);
    const response = createDlt645ReadResponse(parsed, { protocol, valueBytes: Buffer.from([1, 2, 3, 4]) });
    const responseParsed = parseDlt645Request(response);
    assert.ok(responseParsed);
    assert.equal(responseParsed.control & 0x80, 0x80);
    assert.deepEqual(responseParsed.data.subarray(0, identifier.length), identifier);
    assert.deepEqual(responseParsed.data.subarray(identifier.length), Buffer.from([1, 2, 3, 4]));
  });
}

function buildDltRequest(control, identifier) {
  const encrypted = Buffer.from([...identifier].map((byte) => (byte + 0x33) & 0xff));
  const frame = Buffer.alloc(12 + encrypted.length);
  frame[0] = 0x68;
  Buffer.from([0x12, 0x90, 0x78, 0x56, 0x34, 0x12]).copy(frame, 1);
  frame[7] = 0x68;
  frame[8] = control;
  frame[9] = encrypted.length;
  encrypted.copy(frame, 10);
  let checksum = 0;
  for (const byte of frame.subarray(0, 10 + encrypted.length)) checksum = (checksum + byte) & 0xff;
  frame[10 + encrypted.length] = checksum;
  frame[11 + encrypted.length] = 0x16;
  return Buffer.concat([Buffer.from([0xfe, 0xfe, 0xfe, 0xfe]), frame]);
}
