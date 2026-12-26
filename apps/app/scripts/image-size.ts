import { readFileSync } from "node:fs";

interface Size {
  readonly width: number;
  readonly height: number;
}

const png = (bytes: Buffer): Size | undefined =>
  bytes.subarray(1, 4).toString("latin1") === "PNG"
    ? { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
    : undefined;

// The size is in the first frame segment, FFC0 to FFCF without the three that mean something else.
const jpeg = (bytes: Buffer): Size | undefined => {
  if (bytes.readUInt16BE(0) !== 0xff_d8) {
    return undefined;
  }

  for (let at = 2; at + 9 < bytes.length; at += 2 + bytes.readUInt16BE(at + 2)) {
    const kind = bytes[at + 1] ?? 0;

    if (kind >= 0xc0 && kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(kind)) {
      return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) };
    }
  }

  return undefined;
};

const webp = (bytes: Buffer): Size | undefined => {
  switch (bytes.subarray(8, 16).toString("latin1")) {
    case "WEBPVP8 ":
      return {
        width: bytes.readUInt16LE(26) % 0x40_00,
        height: bytes.readUInt16LE(28) % 0x40_00,
      };
    case "WEBPVP8L": {
      const bits = bytes.readUInt32LE(21);

      return { width: (bits % 0x40_00) + 1, height: (Math.floor(bits / 0x40_00) % 0x40_00) + 1 };
    }

    case "WEBPVP8X":
      return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
    default:
      return undefined;
  }
};

export const imageSize = (file: string): Size => {
  const bytes = readFileSync(file);
  const size = png(bytes) ?? jpeg(bytes) ?? webp(bytes);

  if (size === undefined) {
    throw new Error(`${file} is not a PNG, JPEG or WebP image.`);
  }

  return size;
};
