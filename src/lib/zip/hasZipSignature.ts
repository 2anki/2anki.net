const ZIP_SIGNATURES = [
  Buffer.from([0x50, 0x4b, 0x03, 0x04]),
  Buffer.from([0x50, 0x4b, 0x05, 0x06]),
  Buffer.from([0x50, 0x4b, 0x07, 0x08]),
];

const SIGNATURE_LENGTH = 4;

// A local file header, the end record of an empty archive, or the spanning
// marker some writers put before the first header. Anything else is not a zip,
// whatever its name says.
export function hasZipSignature(bytes: Uint8Array): boolean {
  if (bytes.length < SIGNATURE_LENGTH) return false;
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, SIGNATURE_LENGTH);
  return ZIP_SIGNATURES.some((signature) => signature.equals(head));
}
