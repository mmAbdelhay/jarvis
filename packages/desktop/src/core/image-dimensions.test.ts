import { describe, expect, it } from "vitest";
import { imageDimensions, imageSizeAllowed } from "./image-dimensions.js";

const pngOf = (w: number, h: number): Buffer => {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "latin1");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};
const riff = (kind: string, body: Buffer): Buffer => {
  const b = Buffer.alloc(20 + body.length);
  b.write("RIFF", 0, "latin1");
  b.write("WEBP", 8, "latin1");
  b.write(kind, 12, "latin1");
  body.copy(b, 20);
  return b;
};

describe("imageDimensions", () => {
  it("reads a PNG's IHDR", () => {
    expect(imageDimensions(pngOf(640, 480))).toEqual({ width: 640, height: 480 });
  });
  it("reads a GIF's logical screen", () => {
    const b = Buffer.alloc(13);
    b.write("GIF89a", 0, "latin1");
    b.writeUInt16LE(320, 6);
    b.writeUInt16LE(200, 8);
    expect(imageDimensions(b)).toEqual({ width: 320, height: 200 });
  });
  it("reads a JPEG's SOF after other segments", () => {
    const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]);
    const sof = Buffer.from([
      0xff, 0xc2, 0x00, 0x0b, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00,
    ]);
    const b = Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof]);
    expect(imageDimensions(b)).toEqual({ width: 640, height: 480 });
  });
  it("reads WebP VP8, VP8L and VP8X", () => {
    const vp8 = Buffer.alloc(12);
    vp8.set([0x9d, 0x01, 0x2a], 3);
    vp8.writeUInt16LE(300, 6);
    vp8.writeUInt16LE(100, 8);
    expect(imageDimensions(riff("VP8 ", vp8))).toEqual({ width: 300, height: 100 });
    // VP8L: width-1 = 299, height-1 = 99 packed in 14 bits each.
    const bits = (299 | (99 << 14)) >>> 0;
    const vp8l = Buffer.alloc(8);
    vp8l[0] = 0x2f;
    vp8l.writeUInt32LE(bits, 1);
    expect(imageDimensions(riff("VP8L", vp8l))).toEqual({ width: 300, height: 100 });
    const vp8x = Buffer.alloc(14);
    vp8x.writeUIntLE(799, 4, 3);
    vp8x.writeUIntLE(599, 7, 3);
    expect(imageDimensions(riff("VP8X", vp8x))).toEqual({ width: 800, height: 600 });
  });
  it("is undefined for anything it cannot read", () => {
    expect(imageDimensions(Buffer.from("not an image at all"))).toBeUndefined();
    expect(imageDimensions(pngOf(0, 5))).toBeUndefined();
    expect(imageDimensions(Buffer.from([0xff, 0xd8, 0xff]))).toBeUndefined();
  });
  it("refuses a huge picture", () => {
    expect(imageSizeAllowed(imageDimensions(pngOf(30000, 30000)))).toBe(false);
    expect(imageSizeAllowed(imageDimensions(pngOf(16385, 10)))).toBe(false);
    expect(imageSizeAllowed(imageDimensions(pngOf(8000, 6000)))).toBe(false);
    expect(imageSizeAllowed(imageDimensions(pngOf(6000, 6000)))).toBe(true);
    expect(imageSizeAllowed(undefined)).toBe(false);
  });
});
