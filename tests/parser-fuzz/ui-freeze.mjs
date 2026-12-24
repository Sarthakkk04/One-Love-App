// End-to-end through the REAL upload control: a hostile file chosen by the user
// must not freeze the page. Needs the dev server on :5173 (never touches it).
//   node tests/parser-fuzz/ui-freeze.mjs
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { encode, kill, launch, reporter, sleep, APP_URL } from './lib.mjs'
import { ROOT } from './extract.js'
import * as C from './craft.js'

const R = reporter('ui-freeze')
const selfie = JSON.parse(readFileSync(join(ROOT, 'fixtures', 'selfie.json'), 'utf8'))

async function tryUpload(name, buf, mime, ms) {
  const browser = await launch()
  try {
    const page = await (await browser.newContext()).newPage()
    await page.goto(APP_URL)
    await page.evaluate((d) => localStorage.setItem('datepe.identity.v2', JSON.stringify({ descriptors: d })), selfie.descriptors)
    await page.reload()
    await page.getByText('Verified with your live selfie').waitFor({ timeout: 30000 })
    await page.locator('input[type=file]').setInputFiles({ name, mimeType: mime, buffer: buf })
    const t0 = Date.now()
    let alive = false
    while (Date.now() - t0 < ms) {
      alive = await Promise.race([page.evaluate(() => 1).then(() => true), sleep(20000).then(() => false)])
      if (!alive) break
      await sleep(1000)
      // a page that freezes right now must not hang the test: race every call
      const n = await Promise.race([page.locator('article.active, [role=alert]').count().catch(() => 0), sleep(20000).then(() => -1)])
      if (n < 0) { alive = false; break }
      if (n > 0) break
    }
    const shown = alive ? await Promise.race([page.locator('article.active, [role=alert]').count().catch(() => 0), sleep(20000).then(() => 0)]) : 0
    return { alive, shown, waited: Date.now() - t0 }
  } finally {
    await kill(browser)
  }
}

const boot = await launch()
const bp = await boot.newPage()
await bp.goto(APP_URL)
await bp.waitForFunction(() => window.__analyze)
const W = await encode(bp, APP_URL + 'sample1.jpg', { type: 'image/webp', quality: 0.8, w: 320, h: 400 })
await kill(boot)

const evil = Buffer.concat([W, C.rawRiffHeader('JUNK', 0xfffffff8), Buffer.alloc(32)])
let r = await tryUpload('profile.webp', W, 'image/webp', 60000)
R.check(r.alive && r.shown > 0, 'control: a normal WebP is analysed and the page stays responsive', r)
r = await tryUpload('profile.webp', evil, 'image/webp', 40000)
R.check(r.alive, 'hostile WebP (valid image + 8 byte trailing chunk header, length -8) does not freeze the page', r)

const thin = await C.pngSolid(20000, 20)
r = await tryUpload('banner.png', thin, 'image/png', 60000)
R.check(r.alive, 'a 20000x20 PNG (1 KB) does not freeze the page for a minute', r)
R.done()

