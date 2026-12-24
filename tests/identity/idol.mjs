// The temple idol photo must never score well: red when a selfie is on file,
// and capped low when the selfie check was skipped.
//   node tests/identity/idol.mjs   (dev server on :5173)
import { chromium } from 'playwright'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
const ROOT = join(import.meta.dirname, '..', '..')
const U = process.env.DATEPE_URL || 'http://127.0.0.1:5173/'
const idol = join(ROOT, 'fixtures', 'idol-temple.jpg')
const fx = JSON.parse(readFileSync(join(ROOT, 'fixtures', 'selfie.json'), 'utf8'))
let fails = 0
const check = (ok, m) => { if (!ok) fails++; console.log((ok ? 'PASS ' : 'FAIL ') + m) }
const b = await chromium.launch({ channel: 'chrome' })
async function run(setup) {
  const p = await (await b.newContext()).newPage()
  await p.goto(U); await setup(p); await p.reload()
  await p.locator('input[type=file]').setInputFiles(idol)
  await p.getByText('Why this score').waitFor({ timeout: 180000 })
  const t = await p.locator('main').innerText()
  await p.close()
  return { score: +(t.match(/(\d+(?:\.\d)?)\s*\/\s*10/) || [])[1], text: t }
}
const v = await run((p) => p.evaluate((x) => localStorage.setItem('datepe.identity.v2', JSON.stringify(x)), fx))
check(v.score <= 3 && /Not you/.test(v.text) && /Blocked before/.test(v.text), 'idol with a selfie on file: red, "Not you", score ' + v.score)
const s = await run((p) => p.evaluate(() => { localStorage.clear(); sessionStorage.setItem('datepe.skip', '1') }))
check(s.score <= 4 && /Not verified/.test(s.text), 'idol with the selfie check skipped: capped, score ' + s.score)
await b.close()
console.log(fails ? fails + ' FAILED' : 'idol checks passed'); process.exit(fails ? 1 : 0)
