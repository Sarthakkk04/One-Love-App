// readExif on hostile TIFF/IFD structures, via the REAL source from analysis.js.
// Run: node --test tests/parser-fuzz/readexif.test.js
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './extract.js'
import { exif, rng } from './harness.js'
import * as C from './craft.js'

const jpeg = readFileSync(join(ROOT, 'public', 'sample0.jpg'))
const OK = (r, what) => {
  assert.equal(r.hang, false, what + ': HANG')
  assert.equal(r.ok, true, what + ': threw ' + r.error)
  assert.equal(typeof r.result, 'object', what + ': must return an object')
}
const withExif = (t, lenOverride) => C.jpegWith(jpeg, [C.app1Exif(t, lenOverride)])

// 16-byte-aligned helper: build IFD0 with ASCII strings stored after the IFD
function strIfd(strings, { le = true, sub } = {}) {
  const entries = []
  const n = strings.length + (sub ? 1 : 0)
  let off = 8 + 2 + n * 12 + 4
  const blobs = []
  for (const [tag, s] of strings) {
    const b = Buffer.concat([C.ascii(s), Buffer.from([0])])
    if (b.length <= 4) entries.push({ tag, type: 2, count: b.length, value: b })
    else {
      entries.push({ tag, type: 2, count: b.length, value: off })
      blobs.push(b)
      off += b.length
    }
  }
  if (sub) entries.push({ tag: 0x8769, type: 4, count: 1, value: off })
  const subBuf = sub
    ? C.tiff(sub.entries ?? [], { le, ifdOffset: 8 }).subarray(8) // IFD body only
    : Buffer.alloc(0)
  return C.tiff(entries, { le, extra: Buffer.concat([...blobs, subBuf]) })
}

// ---------------- sanity ----------------
test('little-endian: make, model, software, date are read', async () => {
  const t = strIfd([
    [0x010f, 'Canon'],
    [0x0110, 'Canon EOS R5'],
    [0x0131, 'Adobe Photoshop 25'],
    [0x0132, '2024:05:17 10:00:00'],
  ])
  const r = await exif(withExif(t))
  OK(r, 'le')
  assert.equal(r.result.make, 'Canon')
  assert.equal(r.result.model, 'Canon EOS R5')
  assert.equal(r.result.software, 'Adobe Photoshop 25')
  assert.equal(r.result.year, 2024)
  assert.ok(r.result.ageYears > 1)
})
test('big-endian: make and model are read', async () => {
  const t = strIfd([[0x010f, 'NIKON CORPORATION'], [0x0110, 'NIKON D850']], { le: false })
  const r = await exif(withExif(t))
  OK(r, 'be')
  assert.equal(r.result.make, 'NIKON CORPORATION')
  assert.equal(r.result.model, 'NIKON D850')
})
test('XMP APP1 before EXIF APP1 does not hide the EXIF', async () => {
  const t = strIfd([[0x010f, 'SONY']])
  const r = await exif(C.jpegWith(jpeg, [C.app1Xmp('<x/>'), C.app1Exif(t)]))
  OK(r, 'xmp first')
  assert.equal(r.result.make, 'SONY')
})
test('non-JPEG input returns {} without error', async () => {
  for (const b of [Buffer.alloc(0), Buffer.from([1]), C.png(), C.riff([C.riffChunk('VP8 ', Buffer.alloc(8))])]) {
    const r = await exif(b)
    OK(r, 'non jpeg')
    assert.deepEqual(r.result, {})
  }
})

// ---------------- hostile structure: terminate, return an object, never throw out ----------------
test('APP1 segment length 0, 1, 2, 3, 0xFFFF terminates', async () => {
  const t = strIfd([[0x010f, 'Canon']])
  for (const len of [0, 1, 2, 3, 0xffff]) OK(await exif(withExif(t, len)), 'len ' + len)
})
test('IFD0 offset pointing outside the buffer / to 0xFFFFFFFF / to itself', async () => {
  for (const off of [0, 1, 8, 0x7fffffff, 0xffffffff, 0x1000000]) {
    OK(await exif(withExif(C.tiff([{ tag: 0x010f, type: 2, count: 1, value: 0 }], { ifdOffset: 8 }).fill(0xff, 4, 8))), 'raw ' + off)
    const t = C.tiff([{ tag: 0x010f, type: 2, count: 6, value: 8 }])
    t.writeUInt32LE(off >>> 0, 4)
    OK(await exif(withExif(t)), 'ifd offset ' + off)
  }
})
test('self-referencing IFD / sub-IFD (0x8769 -> IFD0 itself) terminates (no recursion)', async () => {
  const t = C.tiff([{ tag: 0x8769, type: 4, count: 1, value: 8 }, { tag: 0x9003, type: 2, count: 20, value: 8 }])
  OK(await exif(withExif(t)), 'self-ref sub ifd')
})
test('entry count 0xFFFF with the buffer ending inside the IFD terminates', async () => {
  const t = C.tiff([{ tag: 0x010f, type: 2, count: 3, value: Buffer.from('AB\0') }])
  t.writeUInt16LE(0xffff, 8)
  OK(await exif(withExif(t)), 'n=0xffff')
})
test('value count 0xFFFFFFFF with data offset beyond the buffer terminates', async () => {
  const t = C.tiff([{ tag: 0x010f, type: 2, count: 0xffffffff, value: 0x7ffffff0 }])
  OK(await exif(withExif(t)), 'count ffffffff')
  const t2 = C.tiff([{ tag: 0x0131, type: 2, count: 0xffffffff, value: 8 }])
  OK(await exif(withExif(t2)), 'count ffffffff in range')
})
test('string offsets beyond the buffer terminate', async () => {
  for (const off of [0xffffffff, 0x80000000, 0x20000, 0x1ffff]) {
    OK(await exif(withExif(C.tiff([{ tag: 0x0110, type: 2, count: 12, value: off }]))), 'str off ' + off.toString(16))
  }
})
test('EXIF with no JPEG data after it / truncated at every byte of the APP1 header', async () => {
  const t = strIfd([[0x010f, 'Canon'], [0x0110, 'Model X']])
  const full = C.jpegWith(Buffer.from([0xff, 0xd8]), [C.app1Exif(t)])
  for (let n = 0; n <= full.length; n++) OK(await exif(full.subarray(0, n)), 'trunc ' + n)
})
test('300 repeated APPn segments before EXIF terminate and EXIF is still found', async () => {
  const segs = Array.from({ length: 300 }, (_, i) => C.seg(0xe2 + (i % 12), C.ascii('x'.repeat(50))))
  const r = await exif(C.jpegWith(jpeg, [...segs, C.app1Exif(strIfd([[0x010f, 'FUJIFILM']]))]))
  OK(r, '300 app')
  assert.equal(r.result.make, 'FUJIFILM')
})

// ---------------- output sanity ----------------
test('a 100 KB string value (count 0xFFFFFFFF, no NUL) is not returned whole', async () => {
  // Software goes straight into a user-facing reason ("Saved by editing software (...)").
  const body = Buffer.concat([C.ascii('Photoshop '), Buffer.alloc(100000, 0x41)])
  const hdr = C.tiff([{ tag: 0x0131, type: 2, count: 0xffffffff, value: 26 }])
  const t = Buffer.concat([hdr, Buffer.alloc(26 - hdr.length), body])
  const r = await exif(C.jpegWith(jpeg, [C.seg(0xe1, Buffer.concat([C.ascii('Exif\0\0'), t.subarray(0, 60000)]))]))
  OK(r, 'huge software')
  assert.ok((r.result.software || '').length <= 256, 'software string is ' + (r.result.software || '').length + ' chars long')
})
test('date with non-numeric month/day does not produce a NaN ageYears', async () => {
  const r = await exif(withExif(strIfd([[0x0132, '2024:ab:cd 10:00:00']])))
  OK(r, 'nan date')
  assert.ok(r.result.ageYears === undefined || Number.isFinite(r.result.ageYears), 'ageYears=' + r.result.ageYears)
})
test('(gap) one out-of-range tag aborts the whole EXIF parse, so the date and photo age are lost', { todo: 'low' }, async () => {
  const t = strIfd([
    [0x010f, 'Canon'],
    [0x0132, '2015:05:17 10:00:00'],
  ])
  // corrupt the FIRST entry (Make) so its string offset is out of range
  t.writeUInt32LE(0x7fffff00, 8 + 2 + 8)
  const r = await exif(withExif(t))
  OK(r, 'corrupt first tag')
  assert.equal(r.result.year, 2015, 'the valid DateTime entry should still be read')
})

// ---------------- seeded fuzz ----------------
test('fuzz: 300 seeded byte mutations of an EXIF block all terminate and return an object', async () => {
  const r = rng(777)
  const base = withExif(strIfd([[0x010f, 'Canon'], [0x0110, 'Canon EOS'], [0x0131, 'Photoshop'], [0x0132, '2023:01:02 03:04:05']], { sub: { entries: [{ tag: 0x9003, type: 2, count: 20, value: 8 }] } })).subarray(0, 600)
  const bad = []
  for (let i = 0; i < 300; i++) {
    const b = Buffer.from(base)
    for (let k = 0, n = 1 + Math.floor(r() * 8); k < n; k++) b[2 + Math.floor(r() * (b.length - 2))] = Math.floor(r() * 256)
    const res = await exif(b, { timeout: 3000 })
    if (res.hang || !res.ok || typeof res.result !== 'object') bad.push({ i, hex: b.subarray(0, 40).toString('hex'), why: res.hang ? 'HANG' : res.error })
  }
  assert.deepEqual(bad, [], JSON.stringify(bad.slice(0, 3)))
})
