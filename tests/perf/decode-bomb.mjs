// A tiny PNG that decodes to hundreds of megapixels. The 36 MP guard in analyze()
// runs AFTER `await image.decode()`, so a compressed file under the 10 MB upload
// cap can still make the browser allocate the full bitmap first. Measures time,
// whether the guard message is shown, and whether the tab survives.
// The PNG is generated into os.tmpdir() (all-zero 8-bit grayscale, ~0.5 MB).
import { createDeflate } from 'node:zlib'
import { createWriteStream, statSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'
import { launch, kill, openApp, reporter, selfieRef, sleep, TMP, saveResult } from './_lib.mjs'

const R = reporter('decode-bomb')
const SIDE = Number(process.env.BOMB_SIDE || 20000) // 400 MP, 1.6 GB decoded as RGBA
const png = join(TMP, `bomb-${SIDE}.png`)

function crc32(buf) {
  let c,
    crc = ~0
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crc = (crc >>> 8) ^ c
  }
  return ~crc >>> 0
}
const chunk = (type, data) => {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}
async function makePng() {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(SIDE, 0)
  ihdr.writeUInt32BE(SIDE, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 0 // grayscale
  const z = createDeflate({ level: 9 })
  const parts = []
  z.on('data', (d) => parts.push(d))
  const row = Buffer.alloc(SIDE + 1)
  for (let y = 0; y < SIDE; y++) if (!z.write(row)) await once(z, 'drain')
  z.end()
  await once(z, 'end')
  const idat = Buffer.concat(parts)
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ws = createWriteStream(png)
  ws.write(Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]))
  ws.end()
  await once(ws, 'finish')
}
await makePng()
const bytes = statSync(png).size
R.info('bomb file', { side: SIDE, megapixels: (SIDE * SIDE) / 1e6, fileKB: Math.round(bytes / 1024) })
R.check(bytes < 10 * 1024 ** 2, 'the file is under the 10 MB upload cap (so the UI accepts it)', Math.round(bytes / 1024) + ' KB')

const browser = await launch()
const out = {}
try {
  const { ctx, page, errors } = await openApp(browser, { reference: selfieRef() })
  await page.reload()
  await page.getByText('Verified with your live selfie').waitFor({ timeout: 30000 })
  let crashed = false
  page.on('crash', () => (crashed = true))
  const t0 = Date.now()
  await page.locator('input[type=file]').setInputFiles(png)
  // either the guard message shows, or a report, or the tab dies / hangs
  const outcome = await Promise.race([
    page.getByRole('alert').waitFor({ timeout: 120000 }).then(async () => 'alert: ' + (await page.getByRole('alert').first().innerText())),
    page.locator('article.active').waitFor({ timeout: 120000 }).then(() => 'report'),
    new Promise((r) => {
      const iv = setInterval(() => crashed && (clearInterval(iv), r('CRASH')), 200)
    }),
  ]).catch((e) => 'timeout/' + e.message.slice(0, 60))
  const ms = Date.now() - t0
  out.outcome = { outcome, ms, crashed }
  R.info('result', out.outcome)
  R.check(!crashed, 'a 400 MP compressed PNG does not crash the tab')
  R.check(/36 megapixels/.test(outcome), 'the user sees the "resize to 36 megapixels" guard message', outcome)
  R.check(ms < 15000, 'the guard answers in < 15 s (a header-only size check would answer in ms)', ms + ' ms')
  await ctx.close().catch(() => {})
} finally {
  await kill(browser)
}
saveResult('decode-bomb', out)
R.done()
