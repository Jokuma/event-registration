// QR code -> PNG image, made in memory (no image files are stored anywhere).
import { encode } from 'uqr';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** Returns PNG bytes (Uint8Array) of a QR code for `text`. 1-bit image, about 500 bytes. */
export async function qrPng(text, scale = 10) {
  const { data, size } = encode(text, { ecc: 'M', border: 3 });
  const px = size * scale;
  const rowLen = 1 + Math.ceil(px / 8);             // 1 filter byte + packed pixels
  const raw = new Uint8Array(rowLen * px);

  const row = new Uint8Array(rowLen);
  for (let y = 0; y < size; y++) {
    row.fill(0xff);                                 // white
    row[0] = 0;                                     // PNG filter: none
    for (let x = 0; x < size; x++) {
      if (!data[y][x]) continue;
      for (let p = x * scale; p < (x + 1) * scale; p++) row[1 + (p >> 3)] &= ~(0x80 >> (p & 7));
    }
    for (let s = 0; s < scale; s++) raw.set(row, (y * scale + s) * rowLen);
  }

  const zlib = new Uint8Array(await new Response(
    new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());

  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, px);
  v.setUint32(4, px);
  ihdr[8] = 1;                                      // bit depth 1, color type 0 (grayscale)

  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib), chunk('IEND', new Uint8Array(0)),
  ];
  const png = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { png.set(p, o); o += p.length; }
  return png;
}
