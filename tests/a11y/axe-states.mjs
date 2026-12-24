// axe-core (wcag2a, wcag2aa, wcag21a/aa, wcag22aa, best-practice) on every distinct UI state.
// One check per state: zero violations expected. Details (selector, rule id, fix hint) are
// printed for each failing rule and the full result is written to <tmp>/datepe-a11y/axe.json.
// Also lists axe "incomplete" (needs manual review) items so contrast on gradients etc. is not lost.
// Run: node tests/a11y/axe-states.mjs   (dev server on :5173, axe-core see _lib.mjs)
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { axe, check, finish, launch, openApp, stillVideo, upload, reportReady, startOver, saveJson, OUT, pngOf, SAMPLE1, DEMO, KEY, SELFIE, URL_DEV, sleep, waitFor, step } from './_lib.mjs'

const all = {}
async function audit(label, page) {
  const r = await axe(page)
  all[label] = r
  const v = r.violations
  const rules = v.map((x) => x.id + ' (' + x.impact + ', ' + x.nodes.length + '+ nodes)').join('; ')
  check(v.length === 0, 'axe clean: ' + label, v.length ? rules : undefined)
  for (const x of v)
    for (const n of x.nodes.slice(0, 3)) console.log('       ' + x.id + ' @ ' + n.target + '  ' + n.summary.slice(0, 200))
  if (r.incomplete.length) console.log('     (needs manual review: ' + r.incomplete.map((x) => x.id + ' x' + x.nodes.length).join(', ') + ')')
}

const cam = stillVideo('still')
const camArgs = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=' + cam]

// ---- A: unverified landing, camera live, dialog -----------------------------
{
  const b = await launch(camArgs)
  try {
    await step('unverified landing', async () => {
      const p = await openApp(b, { seeded: false, ctxOpts: { permissions: ['camera'] }, query: '?challenges=turn,smile' })
      await audit('landing, unverified (selfie card)', p)
      await p.getByRole('button', { name: /how it works/i }).click()
      await sleep(300)
      await audit('How it works dialog open (unverified)', p)
      await p.keyboard.press('Escape')
      await p.getByRole('button', { name: /open camera/i }).click()
      await waitFor(() => p.locator('.steps li').count().then((n) => n > 0), 60000)
      await sleep(1500)
      await audit('enrollment, camera live', p)
      await p.screenshot({ path: join(OUT, 'live.png') })
    })
  } finally {
    await b.close()
  }
}

// ---- B: enrollment error ----------------------------------------------------
{
  const b = await launch()
  try {
    await step('enrollment error', async () => {
      const ctx = await b.newContext()
      await ctx.addInitScript(() => {
        Object.defineProperty(navigator, 'mediaDevices', {
          configurable: true,
          value: { getUserMedia: async () => { const e = new Error('x'); e.name = 'NotAllowedError'; throw e } },
        })
      })
      const p = await ctx.newPage()
      await p.goto(URL_DEV)
      await p.evaluate(() => localStorage.clear())
      await p.reload()
      await p.getByRole('button', { name: /open camera/i }).click()
      await p.locator('.enroll [role=alert]').waitFor()
      await audit('enrollment error (camera blocked)', p)
    })
  } finally {
    await b.close()
  }
}

// ---- C: verified flows -----------------------------------------------------
{
  const b = await launch()
  try {
    const p = await openApp(b, { seeded: true })
    await step('verified landing', async () => {
      await audit('landing, verified', p)
      await p.getByRole('button', { name: 'Compare 3' }).click()
      await audit('landing, verified, Compare 3 tab', p)
      await p.getByRole('button', { name: 'Single photo' }).click()
      await p.getByRole('button', { name: /drop|choose/i }).first().focus()
      await p.evaluate(() => {}) // keep focus
      // error state (wrong type)
      const bad = join(OUT, 'notes.txt')
      writeFileSync(bad, 'not an image')
      await upload(p, bad)
      await p.locator('.upload [role=alert]').waitFor()
      await audit('landing, upload error alert', p)
    })
    await step('progress + good report', async () => {
      await p.getByRole('button', { name: 'Single photo' }).click()
      await upload(p, SAMPLE1)
      await p.locator('.progress').waitFor({ timeout: 20000 })
      await audit('progress state', p)
      await reportReady(p)
      await audit('single report, good photo (matches selfie)', p)
      await p.screenshot({ path: join(OUT, 'report-good.png'), fullPage: true })
      await p.getByLabel('Explicit, private or missing consent').check()
      await sleep(600)
      await audit('single report, safety flag ticked', p)
      await startOver(p)
    })
    await step('blocked report', async () => {
      await upload(p, DEMO(2))
      await reportReady(p)
      await audit('single report, blocked (not you)', p)
      await startOver(p)
    })
    await step('review report', async () => {
      await upload(p, pngOf(SAMPLE1, 'shot'))
      await reportReady(p)
      await audit('single report, review (png, no camera data)', p)
      await startOver(p)
    })
    await step('compare 3', async () => {
      await p.getByRole('button', { name: 'Compare 3' }).click()
      await upload(p, [SAMPLE1, DEMO(2), pngOf(SAMPLE1, 'shot')])
      await reportReady(p, 240000)
      await audit('compare-3 ranking + report', p)
      await p.getByRole('button', { name: /how it works/i }).click()
      await sleep(300)
      await audit('How it works dialog open (verified, with report behind)', p)
      await p.keyboard.press('Escape')
    })
  } finally {
    await b.close()
  }
}

// ---- D: mobile 360px, reduced motion, forced colors -------------------------
{
  const b = await launch()
  try {
    await step('mobile', async () => {
      const p = await openApp(b, { seeded: true, viewport: { width: 360, height: 740 }, ctxOpts: { isMobile: true, hasTouch: true } })
      await audit('mobile 360px landing, verified', p)
      await upload(p, SAMPLE1)
      await reportReady(p)
      await audit('mobile 360px single report', p)
      const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      check(overflow <= 0, 'mobile 360px: no horizontal scroll on the report', overflow + 'px overflow')
    })
    await step('reduced motion + forced colors', async () => {
      const p = await openApp(b, { seeded: true, ctxOpts: { reducedMotion: 'reduce', forcedColors: 'active' } })
      await audit('prefers-reduced-motion + forced-colors landing', p)
      await upload(p, SAMPLE1)
      await reportReady(p)
      await audit('prefers-reduced-motion + forced-colors report', p)
    })
  } finally {
    await b.close()
  }
}

saveJson('axe.json', all)
finish('axe-states')


