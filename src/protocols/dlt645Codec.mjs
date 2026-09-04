const WAKE = Buffer.from([0xfe, 0xfe, 0xfe, 0xfe]);

export function parseDlt645Request(buffer) {
  if (!Buffer.isBuffer(buffer)) return null;
  const start = buffer.indexOf(0x68);
  if (start < 0 || buffer.length < start + 12 || buffer[start + 7] !== 0x68) return null;
  const dataLength = buffer[start + 9];
  const frameLength = 12 + dataLength;
  if (buffer.length < start + frameLength || buffer[start + frameLength - 1] !== 0x16) return null;
  const frame = buffer.subarray(start, start + frameLength);
  const checksum = checksumDlt(frame.subarray(0, 10 + dataLength));
  if (frame[10 + dataLength] !== checksum) return null;
  return {
    consumed: start + frameLength,
    address: Buffer.from(frame.subarray(1, 7)),
    control: frame[8],
    data: Buffer.from([...frame.subarray(10, 10 + dataLength)].map((byte) => (byte - 0x33) & 0xff)),
  };
}

export function createDlt645ReadResponse(request, { protocol = "DLT", valueBytes = Buffer.from([0x12, 0x34, 0x56, 0x78]) } = {}) {
  const identifierLength = protocol === "DLT97" ? 2 : 4;
  const identifier = request.data.subarray(0, identifierLength);
  const plainData = Buffer.concat([identifier, valueBytes]);
  const encrypted = Buffer.from([...plainData].map((byte) => (byte + 0x33) & 0xff));
  const frame = Buffer.alloc(12 + encrypted.length);
  frame[0] = 0x68;
  request.address.copy(frame, 1);
  frame[7] = 0x68;
  frame[8] = request.control | 0x80;
  frame[9] = encrypted.length;
  encrypted.copy(frame, 10);
  frame[10 + encrypted.length] = checksumDlt(frame.subarray(0, 10 + encrypted.length));
  frame[11 + encrypted.length] = 0x16;
  return Buffer.concat([WAKE, frame]);
}

export function checksumDlt(buffer) {
  let sum = 0;
  for (const byte of buffer) sum = (sum + byte) & 0xff;
  return sum;
}
