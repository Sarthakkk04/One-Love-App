// Shared helpers for the accessibility / UX audit (tests/a11y/*.mjs).
// Needs a dev server: http://127.0.0.1:5173 by default, or set DEV_URL=http://127.0.0.1:<port>/ .
// axe-core is NOT a project dependency. It is loaded from, in order:
//   $AXE_PATH, <project>/node_modules/axe-core/axe.min.js, <tmpdir>/datepe-axe/node_modules/axe-core/axe.min.js
// Install it outside the project with:  cd $env:TEMP\datepe-axe ; npm i axe-core
// All generated media and screenshots go to the OS temp dir: Vite reloads the page when
// project files change.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import ffmpeg from '@ffmpeg-installer/ffmpeg'

export const URL_DEV = process.env.DEV_URL || 'http://127.0.0.1:5173/'
export const ROOT = resolve(import.meta.dirname, '..', '..')
export const pub = (f) => join(ROOT, 'public', f)
export const SAMPLE0 = pub('sample0.jpg')
export const SAMPLE1 = pub('sample1.jpg')
export const SAMPLE2 = pub('sample2.jpg')
export const DEMO = (n) => join(ROOT, 'node_modules', '@vladmandic', 'face-api', 'demo', 'sample' + n + '.jpg')
export const KEY = 'datepe.identity.v2'
export const SELFIE = readFileSync(join(ROOT, 'fixtures', 'selfie.json'), 'utf8')
export const OUT = join(tmpdir(), 'datepe-a11y')
mkdirSync(OUT, { recursive: true })

// ---- tiny harness ----------------------------------------------------------
let fails = 0,
  runs = 0
const failed = []
export function check(ok, msg, detail) {
  runs++
  if (!ok) {
    fails++
    failed.push(msg)
  }
  console.log(
    (ok ? 'PASS ' : 'FAIL ') + msg + (!ok && detail !== undefined ? '\n     -> ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''),
  )
  return ok
}
// A suggestion (best practice, not a WCAG failure): printed as SUGG, never fails the run.
export const suggestions = []
export function suggest(ok, msg, detail) {
  if (!ok) suggestions.push(msg)
  console.log((ok ? 'PASS ' : 'SUGG ') + msg + (!ok && detail !== undefined ? '\n     -> ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''))
  return ok
}
export function finish(name) {
  console.log('\n' + name + ': ' + (runs - fails) + '/' + runs + ' checks passed' + (fails ? ', ' + fails + ' FAILED' : ''))
  if (fails) console.log('Failed:\n - ' + failed.join('\n - '))
  if (suggestions.length) console.log(suggestions.length + ' suggestion(s) (not failures):\n - ' + suggestions.join('\n - '))
  process.exit(fails ? 1 : 0)
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export async function waitFor(fn, ms = 20000, every = 100) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v
    await sleep(every)
  }
  return false
}
export async function step(name, fn) {
  try {
    await fn()
  } catch (e) {
    check(false, name + ' (threw)', String(e.stack || e).split('\n').slice(0, 4).join(' | '))
  }
}

// ---- axe -------------------------------------------------------------------
const axePath = [process.env.AXE_PATH, join(ROOT, 'node_modules', 'axe-core', 'axe.min.js'), join(tmpdir(), 'datepe-axe', 'node_modules', 'axe-core', 'axe.min.js')].find((p) => p && existsSync(p))
export const AXE_SRC = axePath ? readFileSync(axePath, 'utf8') : null
export const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']

// Run axe in the page. Returns { violations, incomplete } slimmed down.
export async function axe(page, { include, tags = TAGS } = {}) {
  if (!AXE_SRC) throw new Error('axe-core not found, see tests/a11y/_lib.mjs header')
  if (!(await page.evaluate(() => !!window.axe))) await page.evaluate(AXE_SRC)
  // let finite fade-in / grow animations finish: axe would read half-transparent text mid-animation
  await page.evaluate(() =>
    Promise.race([
      Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))),
      new Promise((r) => setTimeout(r, 2500)),
    ]),
  )
  return page.evaluate(
    async ([tags, include]) => {
      const r = await window.axe.run(include ? { include: [[include]] } : document, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations', 'incomplete'] })
      const slim = (list) =>
        list.map((v) => ({
          id: v.id,
          impact: v.impact,
          tags: v.tags.filter((t) => t.startsWith('wcag') || t === 'best-practice'),
          help: v.help,
          nodes: v.nodes.slice(0, 6).map((n) => ({ target: n.target.join(' '), html: n.html.slice(0, 160), summary: (n.failureSummary || '').replace(/\s+/g, ' ').slice(0, 260) })),
        }))
      return { violations: slim(r.violations), incomplete: slim(r.incomplete) }
    },
    [tags, include ?? null],
  )
}

// ---- browser / page --------------------------------------------------------
export const launch = (args = []) => chromium.launch({ channel: 'chrome', args })
export async function openApp(browser, { seeded = true, viewport = { width: 1280, height: 900 }, query = '', ctxOpts = {} } = {}) {
  const ctx = await browser.newContext({ viewport, ...ctxOpts })
  const page = await ctx.newPage()
  page.setDefaultTimeout(60000)
  page.errors = []
  page.on('pageerror', (e) => page.errors.push(String(e.message)))
  await page.goto(URL_DEV + query)
  await page.evaluate(([k, v, seeded]) => {
    localStorage.clear()
    if (seeded) localStorage.setItem(k, v)
  }, [KEY, SELFIE, seeded])
  await page.reload()
  await page.locator('h1').waitFor()
  return page
}

// ---- fixtures --------------------------------------------------------------
// Fake webcam: a looping y4m made from a sample photo (same recipe as selfie.mjs).
export function stillVideo(name = 'still', file = SAMPLE0) {
  const out = join(OUT, name + '.y4m')
  if (!existsSync(out)) {
    execFileSync(ffmpeg.path, ['-y', '-loglevel', 'error', '-loop', '1', '-t', '6', '-i', file, '-vf', 'crop=440:330:60:240,scale=640:480,setsar=1,fps=10', '-pix_fmt', 'yuv420p', out])
  }
  return out
}
// A PNG with no camera data: scores as a "screenshot" review photo.
export function pngOf(file, name) {
  const out = join(OUT, name + '.png')
  if (!existsSync(out)) execFileSync(ffmpeg.path, ['-y', '-loglevel', 'error', '-i', file, out])
  return out
}
export const saveJson = (name, data) => writeFileSync(join(OUT, name), JSON.stringify(data, null, 2))

export const reportReady = (page, ms = 120000) => page.locator('article.panel.active').first().waitFor({ timeout: ms })
export const upload = (page, files) => page.locator('input[type=file]').setInputFiles(files)
export const startOver = async (page) => {
  await page.getByRole('button', { name: /start over/i }).click()
  await page.locator('.upload').waitFor()
}

