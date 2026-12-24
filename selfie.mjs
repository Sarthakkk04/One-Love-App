// End-to-end check of the live-selfie gate and the photo trust checks, in real
// Chrome with a FAKE webcam built from the sample photos. Needs the dev server
// on :5173 (npm run dev). Exits 1 on any failure.
//   replay   : a frozen photo held to the camera must not pass the liveness steps
//   live     : a face that does the asked prompts passes and is stored
//   matching : her own photos match; a stranger is blocked
//   photos   : collage, tiny picture and AI-labelled files are blocked
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import ffmpeg from '@ffmpeg-installer/ffmpeg'
import { evaluate } from './score.js'

const URL = 'http://127.0.0.1:5173/'
const stranger = 'node_modules/@vladmandic/face-api/demo/sample2.jpg'
// outside the project, or Vite's file watcher reloads the page mid-test
const tmp = mkdtempSync(join(tmpdir(), 'datepe-'))
const still = join(tmp, 'still.y4m')
let fails = 0
const check = (ok, msg) => {
  if (!ok) fails++
  console.log((ok ? 'PASS ' : 'FAIL ') + msg)
}

// Fake webcam: one sample photo, frozen.
const sh = (args) =>
  execFileSync(ffmpeg.path, ['-y', '-loglevel', 'error', ...args])
const crop = 'crop=440:330:60:240,scale=640:480,setsar=1,fps=10'
sh([
  '-loop',
  '1',
  '-t',
  '6',
  '-i',
  'public/sample0.jpg',
  '-vf',
  crop,
  '-pix_fmt',
  'yuv420p',
  still,
])

async function session(video, fn, query = '') {
  const b = await chromium.launch({
    channel: 'chrome',
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--use-file-for-fake-video-capture=' + video,
    ],
  })
  const p = await (await b.newContext({ permissions: ['camera'] })).newPage()
  p.on('pageerror', (e) => check(false, 'page error: ' + e.message))
  await p.goto(URL + query)
  await p.evaluate(() => localStorage.clear())
  await p.reload()
  try {
    await fn(p)
  } finally {
    await b.close()
  }
}
const verified = (p, ms) =>
  p
    .getByText(/Verified with your live selfie/)
    .waitFor({ timeout: ms })
    .then(
      () => true,
      () => false,
    )

// 1. replay attack: turn + smile are asked, a still photo cannot turn
await session(
  still,
  async (p) => {
    await p.getByRole('button', { name: /open camera/i }).click()
    check(
      !(await verified(p, 30000)),
      'replay: a frozen photo does NOT pass the liveness steps',
    )
    check(
      /turn your head/i.test(await p.locator('.hint').innerText()),
      'replay: it is stuck on the head-turn step',
    )
  },
  '?challenges=turn,smile',
)

// 2. live pass + matching (smile pinned: the sample footage cannot turn its head)
await session(
  still,
  async (p) => {
    await p.getByRole('button', { name: /open camera/i }).click()
    check(
      await verified(p, 60000),
      'live: look straight, smile, look straight, passes',
    )
    const stored = await p.evaluate(
      () => JSON.parse(localStorage.getItem('datepe.identity.v2')).descriptors,
    )
    check(
      stored.length >= 2 &&
        stored.length <= 4 &&
        stored.every((d) => d.length === 128),
      'live: only ' + stored.length + ' x 128 numbers are stored, no picture',
    )
    const photo = async (label, file) => {
      await p.locator('input[type=file]').setInputFiles(file)
      await p.waitForSelector('article.panel', { timeout: 90000 })
      const out = {
        chips: (await p.locator('.chips').first().innerText()).replace(
          /\s+/g,
          ' ',
        ),
        trust: await p.locator('.integrity b').first().innerText(),
        score: parseFloat(await p.locator('.ring b').first().innerText()),
      }
      await p.getByRole('button', { name: /start over/i }).click()
      return out
    }
    const own = await photo('own', 'public/sample1.jpg')
    check(
      /Matches your selfie/.test(own.chips) && /no integrity/.test(own.trust),
      'matching: her other photo matches ' + JSON.stringify(own),
    )
    const other = await photo('stranger', stranger)
    check(
      (/Not you/.test(other.chips) &&
        /blocked/.test(other.trust) &&
        other.score <= 3) ||
        (/Weak selfie match/.test(other.chips) && other.score <= 6),
      'matching: a stranger is blocked, or held back as a weak match (never leads) ' +
        JSON.stringify(other),
    )
  },
  '?challenges=smile',
)

// 3. photo checks, through the real analysis + scoring (reference = sample0's face)
const b = await chromium.launch({ channel: 'chrome' })
const p = await b.newPage()
await p.goto(URL)
await p.waitForFunction(() => window.__analyze && window.__prints)
const bytes = (f) => readFileSync(f)
const b64 = (buf) => buf.toString('base64')
const run = (buf, mime, ref) =>
  p.evaluate(
    async ([b64, mime, ref]) => {
      const arr = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      const m = await window.__analyze(
        URL.createObjectURL(new Blob([arr], { type: mime })),
        () => {},
        ref,
      )
      delete m.overlay
      return m
    },
    [b64(buf), mime, ref],
  )
const canvasPng = (draw, w, h, type = 'image/jpeg') =>
  p
    .evaluate(
      async ([draw, w, h, type]) => {
        const load = async (u) => {
          const i = new Image()
          i.src = u
          await i.decode()
          return i
        }
        const cv = document.createElement('canvas')
        cv.width = w
        cv.height = h
        const c = cv.getContext('2d')
        c.fillStyle = '#fff'
        c.fillRect(0, 0, w, h)
        for (const d of draw) c.drawImage(await load(d.u), d.x, d.y, d.w, d.h)
        const blob = await new Promise((r) => cv.toBlob(r, type, 0.92))
        return Array.from(new Uint8Array(await blob.arrayBuffer()))
      },
      [draw, w, h, type],
    )
    .then(Buffer.from)
const u = (f) => 'data:image/jpeg;base64,' + b64(bytes(f))
const ref = await p.evaluate(async (u) => {
  const arr = Uint8Array.from(atob(u.split(',')[1]), (c) => c.charCodeAt(0))
  return window.__prints(
    URL.createObjectURL(new Blob([arr], { type: 'image/jpeg' })),
  )
}, u('public/sample0.jpg'))
const s1 = u('public/sample1.jpg'),
  s0 = u('public/sample0.jpg')
const W = 508,
  H = 900
const verdict = async (label, buf, mime, want) => {
  const m = await run(buf, mime, ref)
  const r = evaluate(m, {})
  const ids = r.integrity.signals.map((s) => s.id)
  check(
    want(r, ids, m),
    label + ' -> score ' + r.score + ', ' + r.role + ', signals [' + ids + ']',
  )
}
await verdict(
  'control: her own photo',
  bytes('public/sample1.jpg'),
  'image/jpeg',
  (r, ids) => ids.length === 0 && r.score > 6,
)
await verdict(
  'collage, side by side',
  await canvasPng(
    [
      { u: s1, x: 0, y: 0, w: W, h: H },
      { u: s0, x: W, y: 0, w: W, h: H },
    ],
    W * 2,
    H,
  ),
  'image/jpeg',
  (r, ids) => ids.includes('collage') && r.role === 'skip' && r.score <= 3,
)
await verdict(
  'collage, 2x2 with white gutters',
  await canvasPng(
    [
      [0, 0, s1],
      [W / 2 + 15, 0, s0],
      [0, H / 2 + 15, s0],
      [W / 2 + 15, H / 2 + 15, s1],
    ].map(([x, y, u]) => ({ u, x, y, w: W / 2 - 5, h: H / 2 - 5 })),
    W + 20,
    H + 20,
  ),
  'image/jpeg',
  (r, ids) => ids.includes('collage') && r.role === 'skip',
)
await verdict(
  'tiny picture (180 px)',
  await canvasPng([{ u: s1, x: 0, y: 0, w: 180, h: 319 }], 180, 319),
  'image/jpeg',
  (r) => r.score <= 5 && r.role !== 'main',
)
// AI labels, written the way generators write them
const jpg = bytes('public/sample1.jpg')
const xmp = Buffer.from(
  'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description Iptc4xmpExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"/></rdf:RDF></x:xmpmeta>',
)
const seg = Buffer.concat([
  Buffer.from([0xff, 0xe1, (xmp.length + 2) >> 8, (xmp.length + 2) & 255]),
  xmp,
])
await verdict(
  'JPEG labelled AI-generated (IPTC)',
  Buffer.concat([jpg.subarray(0, 2), seg, jpg.subarray(2)]),
  'image/jpeg',
  (r, ids) => ids.includes('ai') && r.role === 'skip',
)
const crcT = new Uint32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc = (a) => {
  let c = ~0
  for (const x of a) c = crcT[(c ^ x) & 255] ^ (c >>> 8)
  return ~c >>> 0
}
const png = await canvasPng(
  [{ u: s1, x: 0, y: 0, w: W, h: H }],
  W,
  H,
  'image/png',
)
const text = Buffer.from(
  'parameters\0a portrait\nNegative prompt: blurry\nSteps: 20, Sampler: Euler a',
  'latin1',
)
const len = Buffer.alloc(4)
len.writeUInt32BE(text.length)
const crcB = Buffer.alloc(4)
crcB.writeUInt32BE(crc(Buffer.concat([Buffer.from('tEXt'), text])))
await verdict(
  'PNG with Stable Diffusion settings',
  Buffer.concat([
    png.subarray(0, 33),
    len,
    Buffer.from('tEXt'),
    text,
    crcB,
    png.subarray(33),
  ]),
  'image/png',
  (r, ids) => ids.includes('ai') && r.role === 'skip',
)
await b.close()
console.log(fails ? fails + ' FAILED' : 'All selfie and trust checks passed')
process.exit(fails ? 1 : 0)
