export function behindPrefix(prefix: Buffer, zip: Buffer): Buffer {
  const out = Buffer.concat([prefix, zip]);
  const end = out.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const directory = out.readUInt32LE(end + 16) + prefix.length;
  out.writeUInt32LE(directory, end + 16);
  let at = directory;
  while (out.readUInt32LE(at) === 0x02014b50) {
    out.writeUInt32LE(out.readUInt32LE(at + 42) + prefix.length, at + 42);
    at +=
      46 +
      out.readUInt16LE(at + 28) +
      out.readUInt16LE(at + 30) +
      out.readUInt16LE(at + 32);
  }
  return out;
}
