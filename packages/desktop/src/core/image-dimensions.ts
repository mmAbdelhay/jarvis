// Pixel size of a PNG, GIF, JPEG or WebP, read from its header alone (no decoding). A chat
// shows an image only when the size is known and sane: a tiny file can hold a picture that
// takes gigabytes to decode.

export type ImageSize = { width: number; height: number };

/** Largest picture a chat decodes: 40 megapixels, and no side over 16,384. */
export const IMAGE_MAX_PIXELS = 40_000_000;
export const IMAGE_MAX_SIDE = 16_384;

const ok = (width: number, height: number): ImageSize | undefined =>
  width > 0 && height > 0 ? { width, height } : undefined;

function png(b: Buffer): ImageSize | undefined {
  if (b.length < 24 || b.subarray(12, 16).toString("latin1") !== "IHDR") return undefined;
  return ok(b.readUInt32BE(16), b.readUInt32BE(20));
}

function gif(b: Buffer): ImageSize | undefined {
  if (b.length < 10) return undefined;
  return ok(b.readUInt16LE(6), b.readUInt16LE(8));
}

function jpeg(b: Buffer): ImageSize | undefined {
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return undefined;
    const marker = b[i + 1] as number;
    if (marker === 0xff) {
      i++;
      continue;
    }
    // Markers without a length: SOI, EOI, RSTn, TEM.
    if (
      marker === 0xd8 ||
      marker === 0xd9 ||
      marker === 0x01 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      i += 2;
      continue;
    }
    const len = b.readUInt16BE(i + 2);
    const sof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (sof) {
      if (i + 9 > b.length) return undefined;
      return ok(b.readUInt16BE(i + 7), b.readUInt16BE(i + 5));
    }
    if (len < 2) return undefined;
    i += 2 + len;
  }
  return undefined;
}

function webp(b: Buffer): ImageSize | undefined {
  if (b.length < 25) return undefined;
  const kind = b.subarray(12, 16).toString("latin1");
  if (kind === "VP8 ") {
    if (b.length < 30) return undefined;
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return undefined;
    return ok(b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff);
  }
  if (kind === "VP8L") {
    if (b[20] !== 0x2f) return undefined;
    const b1 = b[21] as number;
    const b2 = b[22] as number;
    const b3 = b[23] as number;
    const b4 = b[24] as number;
    return ok(1 + (b1 | ((b2 & 0x3f) << 8)), 1 + ((b2 >> 6) | (b3 << 2) | ((b4 & 0x0f) << 10)));
  }
  if (kind === "VP8X") {
    if (b.length < 30) return undefined;
    return ok(1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3));
  }
  return undefined;
}

/** The width and height in the header of a PNG, GIF, JPEG or WebP; undefined when unknown. */
export function imageDimensions(b: Buffer): ImageSize | undefined {
  if (b.length >= 8 && b.readUInt32BE(0) === 0x89504e47) return png(b);
  if (b.length >= 4 && b.subarray(0, 4).toString("latin1") === "GIF8") return gif(b);
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) return jpeg(b);
  if (
    b.length >= 12 &&
    b.subarray(0, 4).toString("latin1") === "RIFF" &&
    b.subarray(8, 12).toString("latin1") === "WEBP"
  ) {
    return webp(b);
  }
  return undefined;
}

/** True when a picture of this size is small enough to decode in the window. */
export const imageSizeAllowed = (s: ImageSize | undefined): s is ImageSize =>
  s !== undefined &&
  s.width <= IMAGE_MAX_SIDE &&
  s.height <= IMAGE_MAX_SIDE &&
  s.width * s.height <= IMAGE_MAX_PIXELS;
