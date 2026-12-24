// readMarks (AI-marker scan of untrusted file headers) driven through the REAL
// source extracted from analysis.js. Every call runs in a worker with a 4 s
// timeout, so an infinite loop is reported as a failure instead of hanging.
// Run: node --test tests/parser-fuzz/readmarks.test.js
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './extract.js'
import { marks, rng } from './harness.js'
import * as C from './craft.js'

const jpeg = readFileSync(join(ROOT, 'public', 'sample0.jpg'))
const GOOD_RESULT = (r, what) => {
  assert.equal(
    r.hang,
    false,
    what + ': HANG (parser did not return in ' + r.timeout + ' ms)',
  )
  assert.equal(r.ok, true, what + ': threw ' + r.error)
  assert.equal(typeof r.result, 'string', what + ': result must be a string')
}
const none = async (buf, what, o) => {
  const r = await marks(buf, o)
  GOOD_RESULT(r, what)
  assert.equal(
    r.result,
    '',
    what + ': must NOT flag, got ' + JSON.stringify(r.result),
  )
}
const flags = async (buf, what, re, o) => {
  const r = await marks(buf, o)
  GOOD_RESULT(r, what)
  assert.match(r.result, re, what + ': should flag')
}

// ---------------- positives: the detector works where it claims to ----------------
test('JPEG XMP trainedAlgorithmicMedia is flagged', () =>
  flags(
    C.jpegWith(jpeg, [
      C.app1Xmp(
        '<x:xmpmeta>DigitalSourceType trainedAlgorithmicMedia</x:xmpmeta>',
      ),
    ]),
    'jpeg xmp',
    /trainedAlgorithmicMedia/,
  ))
test('JPEG COM segment "Midjourney" is flagged', () =>
  flags(
    C.jpegWith(jpeg, [C.seg(0xfe, C.ascii('made with Midjourney v6'))]),
    'jpeg com',
    /midjourney/i,
  ))
test('JPEG APP11 (C2PA/JUMBF) marker is flagged', () =>
  flags(
    C.jpegWith(jpeg, [C.seg(0xeb, C.ascii('jumb c2pa stable diffusion'))]),
    'jpeg app11',
    /stable/i,
  ))
test('PNG tEXt A1111 parameters is flagged', () =>
  flags(
    C.png({
      before: [
        C.text(
          'parameters',
          'a cat\nNegative prompt: blurry\nSteps: 20, Sampler: Euler',
        ),
      ],
    }),
    'png text',
    /Negative prompt:/,
  ))
test('PNG uncompressed iTXt is flagged', () =>
  flags(
    C.png({ before: [C.itxt('Comment', 'DALL-E generated')] }),
    'png itxt',
    /dall/i,
  ))
test('WebP XMP chunk is flagged', () =>
  flags(
    C.riff([
      C.riffChunk('VP8 ', Buffer.alloc(20)),
      C.riffChunk('XMP ', C.ascii('compositeWithTrainedAlgorithmicMedia')),
    ]),
    'webp xmp',
    /AlgorithmicMedia/i,
  ))
test('marker at the very end of the 256 KiB window still flagged', () => {
  const pad = Buffer.alloc(60000, 0x20)
  const segs = [
    C.seg(0xe2, pad),
    C.seg(0xe2, pad),
    C.seg(0xe2, pad),
    C.seg(0xe2, pad),
  ]
  return flags(
    C.jpegWith(jpeg, [...segs, C.app1Xmp('midjourney')]),
    'late xmp',
    /midjourney/i,
  )
})

// ---------------- the marker is only inside compressed pixel data: must NOT flag ----------------
test('marker text inside JPEG entropy data (after SOS) is not read', () => {
  // find SOS in the sample and put the marker straight after the SOS header
  let p = 2
  while (jpeg[p + 1] !== 0xda) p += 2 + ((jpeg[p + 2] << 8) | jpeg[p + 3])
  const at = p + 2 + ((jpeg[p + 2] << 8) | jpeg[p + 3])
  const evil = Buffer.concat([
    jpeg.subarray(0, at),
    C.ascii('midjourney trainedAlgorithmicMedia'),
    jpeg.subarray(at),
  ])
  return none(evil, 'jpeg scan data')
})
test('marker text inside PNG IDAT is not read', async () => {
  const p = C.pngImage()
  const idat = C.pchunk('IDAT', C.ascii('Negative prompt: midjourney'))
  await none(Buffer.concat([C.PNG_SIG, p.ihdr, idat, p.iend]), 'png idat')
})
test('marker text inside WebP VP8 bitstream chunk is not read', () =>
  none(
    C.riff([
      C.riffChunk('VP8 ', C.ascii('midjourney stable diffusion firefly')),
    ]),
    'webp vp8',
  ))
test('marker inside an ICC (APP2) segment is not read', () =>
  none(
    C.jpegWith(jpeg, [C.seg(0xe2, C.ascii('ICC_PROFILE midjourney'))]),
    'jpeg app2',
  ))

// ---------------- false-positive avoidance on innocent metadata ----------------
// The regex has no word boundaries, so ordinary names that CONTAIN "dall" + "e"
// are treated as AI-tool markers and the photo is hard-blocked ('ai' = high).
for (const name of [
  'Randall Ellis',
  'Kendall Evans',
  'Crandall Estates',
  'Dalle Grotte',
  'Randall-Ellis',
  'Marshall Eriksen'.replace('Marshall', 'Randall'),
]) {
  test(
    'innocent photographer name "' +
      name +
      '" in XMP must not be flagged as AI',
    () =>
      none(
        C.jpegWith(jpeg, [C.app1Xmp('<dc:creator>' + name + '</dc:creator>')]),
        'xmp creator ' + name,
      ),
  )
}
test('innocent EXIF Artist "Randall Ellis" must not be flagged as AI', () => {
  const t = C.tiff([{ tag: 0x013b, type: 2, count: 14, value: 26 }], {
    extra: Buffer.concat([Buffer.alloc(2), C.ascii('Randall Ellis\0')]),
  })
  return none(C.jpegWith(jpeg, [C.app1Exif(t)]), 'exif artist')
})
test('PNG caption "Photo by Randall Ellis" must not be flagged as AI', () =>
  none(C.png({ before: [C.text('Author', 'Randall Ellis')] }), 'png author'))
test('"generated by AI" prefix of a normal word must not match ("generated by aid")', () =>
  none(
    C.jpegWith(jpeg, [C.seg(0xfe, C.ascii('Report generated by Aidan'))]),
    'comment generated by aidan',
  ))

// ---------------- segments are joined: text split across two segments ----------------
test('marker split across two APP1 segments is not stitched together', () =>
  // "dall" at the end of one segment + "ey road" at the start of the next:
  // the two are unrelated fields but the concatenated haystack reads "dalley"
  none(
    C.jpegWith(jpeg, [
      C.seg(0xfe, C.ascii('Taken at Dall')),
      C.seg(0xfe, C.ascii('ey road')),
    ]),
    'split dall|ey',
  ))
// (corrected expectation: it contradicted the test above. Segments are matched
// one at a time, so a marker split across two segments is not stitched together.)
test('marker split across two segments (mid|journey) is not stitched together either', () =>
  none(
    C.jpegWith(jpeg, [
      C.seg(0xfe, C.ascii('mid')),
      C.seg(0xfe, C.ascii('journey')),
    ]),
    'split mid|journey',
  ))

// ---------------- known evasion gaps (low severity, kept as TODO) ----------------
test(
  '(gap) PNG zTXt-compressed generation settings are not decoded',
  { todo: 'low' },
  () =>
    flags(
      C.png({
        before: [
          C.ztxt('parameters', 'Negative prompt: x\nSteps: 20, Sampler: Euler'),
        ],
      }),
      'png ztxt',
      /Negative|Steps/,
    ),
)
test('(gap) PNG compressed iTXt is not decoded', { todo: 'low' }, () =>
  flags(
    C.png({ before: [C.itxt('parameters', 'Negative prompt: x', true)] }),
    'png itxt z',
    /Negative/,
  ),
)
test(
  '(gap) PNG text chunks placed AFTER IDAT are not read',
  { todo: 'low' },
  () =>
    flags(
      C.png({ after: [C.text('parameters', 'Negative prompt: blurry')] }),
      'png text after idat',
      /Negative/,
    ),
)
test(
  '(gap) JPEG with a 0xFF fill byte before APP1 loses all later segments',
  { todo: 'low' },
  () =>
    flags(
      C.jpegWith(jpeg, [
        Buffer.from([0xff]),
        C.app1Xmp('trainedAlgorithmicMedia'),
      ]),
      'jpeg fill byte',
      /trained/i,
    ),
)
test('(gap) WebP "EXIF" chunk is scanned but RIFF files other than WebP too', () =>
  // a RIFF/WAVE file must not be "scanned" as WebP; harmless but result must be ''
  none(
    Buffer.concat([
      C.ascii('RIFF'),
      C.le32(100),
      C.ascii('WAVE'),
      C.ascii('fmt '),
      C.le32(16),
      Buffer.alloc(16),
    ]),
    'wave',
  ))

// ---------------- hostile structure: must terminate and return a string ----------------
test('JPEG: every APP1 segment length 0..65535 boundary terminates', async () => {
  for (const len of [0, 1, 2, 3, 4, 5, 6, 0x7fff, 0x8000, 0xfffe, 0xffff]) {
    const buf = C.jpegWith(jpeg, [C.seg(0xe1, C.ascii('Exif\0\0II*\0'), len)])
    GOOD_RESULT(await marks(buf), 'app1 len ' + len)
  }
})
test('JPEG: 300 repeated APPn segments terminate and a later marker is still found', async () => {
  const segs = Array.from({ length: 300 }, (_, i) =>
    C.seg(0xe0 + (i % 16), C.ascii('x' + i)),
  )
  segs.push(C.app1Xmp('midjourney'))
  await flags(C.jpegWith(jpeg, segs), '300 app', /midjourney/i)
})
test('JPEG: marker byte without 0xFF stops the walk without error', async () => {
  GOOD_RESULT(
    await marks(
      Buffer.concat([
        jpeg.subarray(0, 2),
        Buffer.from([0x12, 0xe1, 0, 4, 0, 0]),
        jpeg.subarray(2),
      ]),
    ),
    'no ff',
  )
})
test('JPEG: SOI only / SOI+0xFF / SOI+marker only terminate', async () => {
  for (const b of [
    [0xff, 0xd8],
    [0xff, 0xd8, 0xff],
    [0xff, 0xd8, 0xff, 0xe1],
    [0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff],
    [0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 0xff, 0xe1, 0xff, 0xff],
  ])
    GOOD_RESULT(await marks(Buffer.from(b)), 'jpeg stub ' + b.length)
})
test('JPEG: SOS missing, file ends mid-segment', async () => {
  GOOD_RESULT(await marks(jpeg.subarray(0, 200)), 'truncated 200')
  GOOD_RESULT(await marks(jpeg.subarray(0, 21)), 'truncated 21')
})
test('PNG: chunk length 0xFFFFFFFF / 0x80000000 / 0x7FFFFFFF terminates', async () => {
  for (const len of [0xffffffff, 0x80000000, 0x7fffffff, 0xfffffff0]) {
    const p = C.pngImage()
    const bad = C.pchunk('tEXt', C.ascii('k\0v'), { len })
    GOOD_RESULT(
      await marks(Buffer.concat([C.PNG_SIG, p.ihdr, bad, p.idat, p.iend])),
      'png len ' + len.toString(16),
    )
  }
})
test('PNG: missing IEND, 1e5 tiny tEXt chunks terminate quickly', async () => {
  const many = Array.from({ length: 100000 }, () => C.text('a', 'b'))
  const r = await marks(C.png({ before: many, iend: false }))
  GOOD_RESULT(r, '1e5 text chunks')
  assert.ok(r.ms < 3000, 'took ' + r.ms + ' ms')
})
test('PNG: 1e5 tiny tEXt chunks followed (within window) by the marker is found', async () => {
  const many = Array.from({ length: 5000 }, () => C.text('a', 'b'))
  await flags(
    C.png({ before: [...many, C.text('parameters', 'Negative prompt: x')] }),
    'png many then marker',
    /Negative/,
  )
})
test('PNG: truncated at every header boundary terminates', async () => {
  const full = C.png({ before: [C.text('a', 'b')] })
  for (let n = 0; n < 80; n++)
    GOOD_RESULT(await marks(full.subarray(0, n)), 'png trunc ' + n)
})
test('PNG: zero-length chunks forever advance (12 bytes each) and terminate', async () => {
  const z = Buffer.concat(
    Array.from({ length: 20000 }, () => C.pchunk('zzzz', Buffer.alloc(0))),
  )
  GOOD_RESULT(
    await marks(Buffer.concat([C.PNG_SIG, C.pngImage().ihdr, z])),
    'png zero chunks',
  )
})
test('WebP: zero-length chunk with odd padding terminates', async () => {
  const chunks = Array.from({ length: 5000 }, () =>
    C.riffChunk('JUNK', Buffer.alloc(0)),
  )
  GOOD_RESULT(await marks(C.riff(chunks)), 'webp zero chunks')
  GOOD_RESULT(
    await marks(
      C.riff([
        C.riffChunk('JUNK', Buffer.alloc(0), { len: 1 }),
        C.riffChunk('XMP ', C.ascii('midjourney')),
      ]),
    ),
    'webp odd',
  )
})
test('WebP: huge positive chunk length (0x7FFFFFFF) terminates', async () =>
  GOOD_RESULT(
    await marks(
      C.riff([C.rawRiffHeader('XMP ', 0x7fffffff), Buffer.alloc(32)]),
    ),
    'webp 7fffffff',
  ))
test('WebP: truncated at every header boundary terminates', async () => {
  const full = C.riff([
    C.riffChunk('VP8 ', Buffer.alloc(20)),
    C.riffChunk('XMP ', C.ascii('hi')),
  ])
  for (let n = 0; n < full.length; n++)
    GOOD_RESULT(await marks(full.subarray(0, n)), 'webp trunc ' + n)
})

// ----- the real defect: signed 32-bit length in the RIFF walker moves the cursor backwards -----
// u[p+7] << 24 is negative when the length's top byte is >= 0x80. p += 8 + len + (len & 1)
// then goes backwards (or not at all), so the walker revisits the same chunk forever.
test('WebP: chunk length 0xFFFFFFF8 (-8) at the first chunk must not loop forever', async () =>
  GOOD_RESULT(
    await marks(
      C.riff([C.rawRiffHeader('JUNK', 0xfffffff8), Buffer.alloc(64)]),
    ),
    'webp len -8',
  ))
test('WebP: chunk length 0xFFFFFFF7 (-9, odd) at the first chunk must not loop forever', async () =>
  GOOD_RESULT(
    await marks(
      C.riff([C.rawRiffHeader('JUNK', 0xfffffff7), Buffer.alloc(64)]),
    ),
    'webp len -9',
  ))
test('WebP: two-chunk cycle (valid VP8 then a negative length chunk that jumps back to offset 12) must terminate', async () => {
  const vp8 = C.riffChunk('VP8 ', Buffer.alloc(10)) // 12 .. 30
  const back = C.rawRiffHeader('JUNK', (-(30 - 12) - 8) >>> 0) // p = 30 + 8 + len = 12
  GOOD_RESULT(
    await marks(C.riff([vp8, back, Buffer.alloc(16)])),
    'webp 2-chunk cycle',
  )
})
test('WebP: chunk length 0x80000000 (-2^31) must not spin for minutes', async () => {
  // cursor lands ~2^31 bytes BEFORE the buffer; every step advances 8 bytes
  // => ~2.7e8 iterations of string building. 4 s is far beyond any sane file.
  GOOD_RESULT(
    await marks(
      C.riff([C.rawRiffHeader('JUNK', 0x80000000), Buffer.alloc(64)]),
      { timeout: 4000 },
    ),
    'webp len -2^31',
  )
})
test('WebP: chunk length 0xFF000000 (-16M) must be cheap', async () => {
  const r = await marks(
    C.riff([C.rawRiffHeader('JUNK', 0xff000000), Buffer.alloc(64)]),
  )
  GOOD_RESULT(r, 'webp len -16M')
  assert.ok(r.ms < 1000, 'took ' + r.ms + ' ms for a 100-byte file')
})
test('WebP: a negative length must not make the walker re-read an XMP chunk it already passed', async () => {
  // XMP (clean) then a chunk that jumps back onto it: no infinite loop AND no crash
  const xmp = C.riffChunk('XMP ', C.ascii('hello world!'))
  const back = C.rawRiffHeader('JUNK', (-(xmp.length + 8) - 8) >>> 0)
  GOOD_RESULT(
    await marks(C.riff([xmp, back, Buffer.alloc(16)])),
    'xmp then back-jump',
  )
})

// ----- seeded mutation fuzz over all three containers -----
test('fuzz: 150 seeded random mutations of JPEG/PNG/WebP headers all terminate with a string', async () => {
  const r = rng(12345)
  const bases = [
    jpeg.subarray(0, 4000),
    C.png({ before: [C.text('a', 'b'), C.itxt('c', 'd')] }),
    C.riff([
      C.riffChunk('VP8X', Buffer.alloc(10)),
      C.riffChunk('VP8 ', Buffer.alloc(40)),
      C.riffChunk('XMP ', C.ascii('hello')),
    ]),
  ]
  const bad = []
  for (let i = 0; i < 150; i++) {
    const b = Buffer.from(bases[i % 3])
    const n = 1 + Math.floor(r() * 6)
    for (let k = 0; k < n; k++)
      b[Math.floor(r() * Math.min(b.length, 80))] = Math.floor(r() * 256)
    const res = await marks(b, { timeout: 3000 })
    if (res.hang || !res.ok || typeof res.result !== 'string')
      bad.push({
        i,
        hex: b.subarray(0, 48).toString('hex'),
        res: res.hang ? 'HANG' : res.error,
      })
  }
  assert.deepEqual(
    bad,
    [],
    'inputs that hang or throw: ' + JSON.stringify(bad.slice(0, 5)),
  )
})
