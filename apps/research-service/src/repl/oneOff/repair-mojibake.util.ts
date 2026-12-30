const MAX_REPAIR_PASSES = 3;

const WINDOWS_1252_DECODER = new TextDecoder("windows-1252");
const WINDOWS_1252_BYTES = new Map(
  Array.from({ length: 256 }, (_, byte) => [WINDOWS_1252_DECODER.decode(Uint8Array.of(byte)), byte])
);
const STRICT_UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

const encodeWindows1252 = (text: string) => {
  const bytes: number[] = [];
  for (const char of text) {
    const byte = WINDOWS_1252_BYTES.get(char);
    if (byte == null) return null;
    bytes.push(byte);
  }
  return Uint8Array.from(bytes);
};

const decodeStrictUtf8 = (bytes: Uint8Array) => {
  try {
    return STRICT_UTF8_DECODER.decode(bytes);
  } catch {
    return null;
  }
};

export const repairMojibake = (text: string) => {
  let repaired = text;
  for (let pass = 0; pass < MAX_REPAIR_PASSES; pass++) {
    const bytes = encodeWindows1252(repaired);
    const decoded = bytes == null ? null : decodeStrictUtf8(bytes);
    if (decoded == null || decoded === repaired) break;
    repaired = decoded;
  }
  return repaired === text ? null : repaired;
};
