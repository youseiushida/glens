/** Minimal image dimension readers for processed_image_dimensions. */

export function imageSize(buf: Uint8Array): { w: number; h: number } | null {
  return png(buf) ?? jpeg(buf) ?? gif(buf) ?? webp(buf);
}

/** MIME type sniffed from the magic bytes; null when unrecognised. */
export function imageMime(b: Uint8Array): string | null {
  if (b.length < 12) return null;
  if (b[0] === 0x89 && b[1] === 0x50) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b[0] === 0x47 && b[1] === 0x49) return "image/gif";
  if (b[0] === 0x52 && b[8] === 0x57) return "image/webp";
  if (b[0] === 0x42 && b[1] === 0x4d) return "image/bmp";
  const brand = String.fromCharCode(...b.subarray(4, 12));
  if (brand.startsWith("ftypavif")) return "image/avif";
  if (/^ftyp(heic|heix|mif1)/.test(brand)) return "image/heic";
  return null;
}

function png(b: Uint8Array) {
  if (b.length < 24 || b[0] !== 0x89 || b[1] !== 0x50) return null;
  const dv = new DataView(b.buffer, b.byteOffset);
  return { w: dv.getUint32(16), h: dv.getUint32(20) };
}

function gif(b: Uint8Array) {
  if (b.length < 10 || b[0] !== 0x47 || b[1] !== 0x49) return null;
  const dv = new DataView(b.buffer, b.byteOffset);
  return { w: dv.getUint16(6, true), h: dv.getUint16(8, true) };
}

function webp(b: Uint8Array) {
  if (b.length < 30 || b[0] !== 0x52 || b[8] !== 0x57) return null; // RIFF....WEBP
  const dv = new DataView(b.buffer, b.byteOffset);
  const fourcc = String.fromCharCode(b[12], b[13], b[14], b[15]);
  if (fourcc === "VP8X") {
    const w = 1 + (b[24] | (b[25] << 8) | (b[26] << 16));
    const h = 1 + (b[27] | (b[28] << 8) | (b[29] << 16));
    return { w, h };
  }
  if (fourcc === "VP8 " && b.length > 30) {
    return {
      w: dv.getUint16(26, true) & 0x3fff,
      h: dv.getUint16(28, true) & 0x3fff,
    };
  }
  if (fourcc === "VP8L") {
    const bits = dv.getUint32(21, true);
    return { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 };
  }
  return null;
}

function jpeg(b: Uint8Array) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let off = 2;
  const dv = new DataView(b.buffer, b.byteOffset);
  while (off + 9 < b.length) {
    if (b[off] !== 0xff) {
      off++;
      continue;
    }
    const marker = b[off + 1];
    // SOF0..SOF15 except DHT(0xC4), JPG(0xC8), DAC(0xCC)
    if (
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      return { w: dv.getUint16(off + 7), h: dv.getUint16(off + 5) };
    }
    const len = dv.getUint16(off + 2);
    off += 2 + len;
  }
  return null;
}
