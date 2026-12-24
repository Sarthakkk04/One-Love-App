// Node-side harness for the vision-robustness suite (drives the dev server on
// :5173 with system Chrome). Everything generated stays in the page or in the
// OS temp dir, never in the project folder (Vite would reload the page).
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

export const HERE = dirname(fileURLToPath(import.meta.url))
export const ROOT = join(HERE, '..', '..')
export const URL_ = process.env.DATEPE_URL || 'http://127.0.0.1:5173/'
const demo = (n) => join(ROOT, 'node_modules/@vladmandic/face-api/demo/sample' + n + '.jpg')

// key -> where the bytes come from. '/x.jpg' keys are fetched by the page itself.
export const ASSETS = {
  s0: '/sample0.jpg',
  s1: '/sample1.jpg',
  s2: '/sample2.jpg',
  ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => ['d' + n, demo(n)])),
}
const pageSource = ['page-core.js', 'page-cases.js']
  .map((f) => readFileSync(join(HERE, f), 'utf8'))
  .join('\n')

// Bring a page into a state where window.V is injected and every asset loaded.
export async function prepare(page) {
  await page.goto(URL_)
  await page.waitForFunction(() => window.__analyze && window.__prints, null, { timeout: 60000 })
  await page.evaluate(pageSource)
  for (const [k, v] of Object.entries(ASSETS)) {
    if (v.startsWith('/')) await page.evaluate((u) => window.V.load(u).then(() => 1), v)
    else
      await page.evaluate(
        ([k, b64]) => window.V.reg(k, b64, 'image/jpeg'),
        [k, readFileSync(v).toString('base64')],
      )
  }
  // asset keys for the /sample*.jpg files point at the url
  await page.evaluate(() => {
    window.V.imgs.s0 = window.V.imgs['/sample0.jpg']; window.V.urls.s0 = '/sample0.jpg'
    window.V.imgs.s1 = window.V.imgs['/sample1.jpg']; window.V.urls.s1 = '/sample1.jpg'
    window.V.imgs.s2 = window.V.imgs['/sample2.jpg']; window.V.urls.s2 = '/sample2.jpg'
  })
}

export async function launch(n = 1) {
  const browser = await chromium.launch({ channel: 'chrome' })
  const pages = []
  const errors = []
  for (let i = 0; i < n; i++) {
    const ctxt = await browser.newContext()
    const p = await ctxt.newPage()
    p.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
    await prepare(p)
    pages.push(p)
  }
  return { browser, pages, errors }
}

// evaluate with automatic recovery when Vite reloads the page mid-test
export async function call(page, fn, arg, tries = 3) {
  for (let i = 0; ; i++) {
    try {
      if (!(await page.evaluate(() => Boolean(window.V?.ready)))) await prepare(page)
      return await page.evaluate(fn, arg)
    } catch (e) {
      const msg = String(e.message)
      if (i < tries - 1 && /context|navigat|destroyed|closed|V is not|Cannot read/.test(msg) && !/Timeout/.test(msg)) {
        await new Promise((r) => setTimeout(r, 1500))
        await prepare(page).catch(() => {})
        continue
      }
      throw e
    }
  }
}
