// Byte-level builders for hostile / odd files. Pure Node, deterministic.
import { deflateSync } from 'node:zlib'

export const u16 = (n) => Buffer.from([(n >> 8) & 255, n & 255])
export const u32 = (n) => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n >>> 0)
  return b
}
export const le32 = (n) => {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n >>> 0)
  return b
}
export const ascii = (s) => Buffer.from(s, 'latin1')

// ---------------- JPEG ----------------
// A real, decodable 1-component 8x8 JPEG is needed for browser tests: callers
// pass real JPEG bytes (re-encoded in Chrome) and we splice segments after SOI.
export function jpegWith(base, segments, { replaceApp0 = false } = {}) {
  if (base[0] !== 0xff || base[1] !== 0xd8) throw new Error('not a jpeg')
  return Buffer.concat([base.subarray(0, 2), ...segments, base.subarray(2)])
}
export const seg = (marker, payload, lenOverride) => {
  const len = lenOverride ?? payload.length + 2
  return Buffer.concat([Buffer.from([0xff, marker]), u16(len), payload])
}
export const app1Exif = (tiff, lenOverride) =>
  seg(0xe1, Buffer.concat([ascii('Exif\0\0'), tiff]), lenOverride)
export const app1Xmp = (text, lenOverride) =>
  seg(0xe1, Buffer.concat([ascii('http://ns.adobe.com/xap/1.0/\0'), ascii(text)]), lenOverride)

// TIFF builder. entries: [{tag, type, count, value(Buffer|number), offsetOverride}]
export function tiff(entries, { le = true, ifdOffset = 8, extra = Buffer.alloc(0), sub } = {}) {
  const w16 = (n) => {
    const b = Buffer.alloc(2)
    le ? b.writeUInt16LE(n) : b.writeUInt16BE(n)
    return b
  }
  const w32 = (n) => {
    const b = Buffer.alloc(4)
    le ? b.writeUInt32LE(n >>> 0) : b.writeUInt32BE(n >>> 0)
    return b
  }
  const head = Buffer.concat([ascii(le ? 'II' : 'MM'), w16(42), w32(ifdOffset)])
  const parts = [head]
  if (ifdOffset > 8) parts.push(Buffer.alloc(ifdOffset - 8))
  parts.push(w16(entries.length))
  for (const e of entries) {
    parts.push(w16(e.tag), w16(e.type ?? 2), w32(e.count ?? 0))
    parts.push(Buffer.isBuffer(e.value) ? Buffer.concat([e.value, Buffer.alloc(4)]).subarray(0, 4) : w32(e.value ?? 0))
  }
  parts.push(w32(0), extra)
  return Buffer.concat(parts)
}

// ---------------- PNG ----------------
const crcTable = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c
  }
  return t
})()
export function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
export const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
export function pchunk(type, data, { len, crc } = {}) {
  const body = Buffer.concat([ascii(type), data])
  return Buffer.concat([u32(len ?? data.length), body, u32(crc ?? crc32(body))])
}
export function pngImage(w = 8, h = 8, rgb = [200, 100, 50]) {
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgb).flat())])
  const raw = Buffer.concat(Array.from({ length: h }, () => row))
  return {
    ihdr: pchunk('IHDR', Buffer.concat([u32(w), u32(h), Buffer.from([8, 2, 0, 0, 0])])),
    idat: pchunk('IDAT', deflateSync(raw)),
    iend: pchunk('IEND', Buffer.alloc(0)),
  }
}
export function png({ before = [], after = [], w, h, rgb, iend = true } = {}) {
  const p = pngImage(w, h, rgb)
  return Buffer.concat([PNG_SIG, p.ihdr, ...before, p.idat, ...after, ...(iend ? [p.iend] : [])])
}
export const text = (k, v) => pchunk('tEXt', Buffer.concat([ascii(k), Buffer.from([0]), ascii(v)]))
export const itxt = (k, v, compressed = false) =>
  pchunk(
    'iTXt',
    Buffer.concat([
      ascii(k),
      Buffer.from([0, compressed ? 1 : 0, 0, 0, 0]),
      compressed ? deflateSync(Buffer.from(v)) : Buffer.from(v),
    ]),
  )
export const ztxt = (k, v) =>
  pchunk('zTXt', Buffer.concat([ascii(k), Buffer.from([0, 0]), deflateSync(Buffer.from(v))]))

// ---------------- RIFF / WebP ----------------
export function riffChunk(type, data, { len, pad = true } = {}) {
  const l = len ?? data.length
  const head = Buffer.concat([ascii(type), le32(l)])
  const padByte = pad && data.length & 1 ? Buffer.from([0]) : Buffer.alloc(0)
  return Buffer.concat([head, data, padByte])
}
export function riff(chunks, { sizeOverride } = {}) {
  const body = Buffer.concat([ascii('WEBP'), ...chunks])
  return Buffer.concat([ascii('RIFF'), le32(sizeOverride ?? body.length), body])
}
// A raw chunk header whose declared length is arbitrary (as an unsigned 32 bit value)
export const rawRiffHeader = (type, len) => Buffer.concat([ascii(type), le32(len)])

// Solid grey PNG of any size, built with a streaming deflater so a 20000x20000
// "decompression bomb" is a few hundred KB and never held in memory raw.
import { createDeflate } from 'node:zlib'
export function pngSolid(w, h, grey = 200) {
  return new Promise((resolve, reject) => {
    const chunks = []
    const z = createDeflate({ level: 9 })
    z.on('data', (d) => chunks.push(d))
    z.on('error', reject)
    z.on('end', () =>
      resolve(
        Buffer.concat([
          PNG_SIG,
          pchunk('IHDR', Buffer.concat([u32(w), u32(h), Buffer.from([8, 0, 0, 0, 0])])),
          pchunk('IDAT', Buffer.concat(chunks)),
          pchunk('IEND', Buffer.alloc(0)),
        ]),
      ),
    )
    const row = Buffer.alloc(w + 1, grey)
    row[0] = 0
    let y = 0
    const pump = () => {
      while (y < h) {
        y++
        if (!z.write(row)) return z.once('drain', pump)
      }
      z.end()
    }
    pump()
  })
}
