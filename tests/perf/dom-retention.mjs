// Does the UI retain detached DOM / <img> / listeners after "Start over"?
// Runs the same upload -> report -> Start over cycle against the PRODUCTION bundle
// (no hooks, no React dev mode), then counts what survives a forced GC.
//   node tests/perf/dom-retention.mjs            production bundle on :9202
//   node tests/perf/dom-retention.mjs --dev      the dev server instead
import { build, serve } from './_build.mjs'
import { launch, kill, reporter, selfieRef, cdp, mb, sample, APP_URL, sleep } from './_lib.mjs'

const R = reporter('dom-retention')
const dev = process.argv.includes('--dev')
let srv, url
if (dev) url = APP_URL
else {
  const b = build()
  srv = await serve(b.dist, 9202)
  url = 'http://127.0.0.1:9202/'
}
const browser = await launch()
try {
  const ctx = await browser.newContext()
  await ctx.addInitScript((d) => localStorage.setItem('datepe.identity.v2', JSON.stringify({ descriptors: d })), selfieRef())
  const page = await ctx.newPage()
  await page.goto(url)
  await page.getByText('Verified with your live selfie').waitFor({ timeout: 30000 })
  const C = await cdp(page)
  // Drive the page ONLY through page.evaluate: Playwright locator / setInputFiles calls
  // pin element handles in the "DevTools console" object group, which looks like a
  // leak in heap snapshots (verified with _retainers.mjs) but is not the app's.
  const cycle = async (n) => {
    await page.evaluate(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      const inp = document.querySelector('input[type=file]')
      const dt = new DataTransfer()
      dt.items.add(new File([bytes], 'p.jpg', { type: 'image/jpeg' }))
      inp.files = dt.files
      inp.dispatchEvent(new Event('change', { bubbles: true }))
    }, sample(n % 3).toString('base64'))
    await page.waitForFunction(() => document.querySelector('article.active'), null, { timeout: 120000, polling: 100 }).then((h) => h.dispose())
    await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /start over/i.test(b.textContent)).click())
    await page.waitForFunction(() => /Verified with your live selfie/.test(document.body.innerText), null, { timeout: 20000, polling: 100 }).then((h) => h.dispose())
  }
  const probe = async () => {
    const heap = await C.heap()
    return { heapMB: mb(heap), nodes: await C.dom(), imgs: await C.count('HTMLImageElement.prototype'), svgs: await C.count('SVGSVGElement.prototype'), divs: await C.count('HTMLDivElement.prototype'), buttons: await C.count('HTMLButtonElement.prototype') }
  }
  await cycle(0)
  await cycle(1)
  const a = await probe()
  const N = 10
  for (let i = 0; i < N; i++) await cycle(i)
  const b2 = await probe()
  R.info(dev ? 'dev server' : 'production bundle', { before: a, after: b2 })
  const per = (k) => (b2[k] - a[k]) / N
  R.check(per('imgs') < 0.5, 'no <img> survives per Start over (detached report images are collectable)', `${per('imgs')} per cycle (${a.imgs} -> ${b2.imgs})`)
  R.check(per('nodes') < 10, 'no DOM subtree survives per Start over', `${per('nodes')} nodes per cycle (${a.nodes} -> ${b2.nodes})`)
  R.check(per('svgs') < 0.5, 'no report <svg> overlay survives per Start over', `${per('svgs')} per cycle (${a.svgs} -> ${b2.svgs})`)
  R.check(b2.heapMB - a.heapMB < 10, 'heap flat', `+${(b2.heapMB - a.heapMB).toFixed(1)} MB`)
  await ctx.close()
} finally {
  await kill(browser)
  await srv?.close()
}
R.done()

