// Layout-related accessibility: touch target size (2.5.8 AA = 24px, 2.5.5 = 44px), reflow at
// 320 px / 400% zoom (1.4.10), 200% zoom (1.4.4), text spacing (1.4.12), mobile focus order vs
// visual order (2.4.3 / 1.3.2), prefers-reduced-motion (2.3.3), forced-colors.
// check = WCAG AA failure, suggest = best practice (prints SUGG, never fails).
// Run: node tests/a11y/layout.mjs   (dev server on :5173)
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, suggest, finish, launch, openApp, upload, reportReady, stillVideo, OUT, ROOT, SAMPLE1, DEMO, step, sleep, pngOf } from './_lib.mjs'

// ---- in-page measurers --------------------------------------------------------
const TARGETS = () => {
  const sel = 'a[href],button:not([disabled]),input:not([disabled]):not([hidden]):not([type=hidden]),select,textarea,[role=button]'
  const name = (e) => (e.getAttribute('aria-label') || e.textContent || e.name || '').trim().replace(/\s+/g, ' ').slice(0, 36)
  return [...document.querySelectorAll(sel)]
    .filter((e) => e.getClientRects().length && getComputedStyle(e).visibility === 'visible' && !e.closest('[inert]'))
    .map((e) => {
      let r = e.getBoundingClientRect()
      // a checkbox is operated through its label: the label box is the target
      const lab = e.labels?.[0]
      if (lab) r = lab.getBoundingClientRect()
      return { name: e.tagName.toLowerCase() + ' "' + name(lab || e) + '"', w: Math.round(r.width), h: Math.round(r.height), x: r.left, y: r.top + scrollY }
    })
}
const OVERFLOW = () => {
  const vw = document.documentElement.clientWidth
  const wide = []
  for (const e of document.body.querySelectorAll('*')) {
    const r = e.getBoundingClientRect()
    if (!r.width || !r.height) continue
    if (e.closest('dialog:not([open])')) continue
    // ignore decorative things that are clipped on purpose
    if (e.closest('[aria-hidden=true]') || e.closest('.art')) continue
    if (r.right > vw + 1 || r.left < -1) wide.push((e.className && typeof e.className === 'string' ? e.tagName.toLowerCase() + '.' + e.className.split(' ')[0] : e.tagName.toLowerCase()) + ' ' + Math.round(r.left) + '..' + Math.round(r.right))
  }
  return { scrollW: document.documentElement.scrollWidth, vw, wide: wide.slice(0, 6) }
}
const CLIPPED = () => {
  const out = []
  for (const e of document.body.querySelectorAll('*')) {
    if (!e.getClientRects().length || e.closest('[aria-hidden=true]') || e.closest('.art') || e.closest('dialog:not([open])')) continue
    const cs = getComputedStyle(e)
    if (!(e.textContent || '').trim()) continue
    const clips = cs.overflowX !== 'visible' || cs.overflowY !== 'visible'
    if (clips && cs.overflowY !== 'auto' && cs.overflowY !== 'scroll' && (e.scrollHeight > e.clientHeight + 2 || e.scrollWidth > e.clientWidth + 2))
      out.push(e.tagName.toLowerCase() + '.' + (e.className?.split?.(' ')[0] || '') + ' ' + e.scrollWidth + 'x' + e.scrollHeight + ' in ' + e.clientWidth + 'x' + e.clientHeight)
    // text taller than a fixed-height box
    if (/px$/.test(cs.height) && e.children.length === 0 && e.scrollHeight > e.clientHeight + 2) out.push('fixed-height ' + e.tagName.toLowerCase() + '.' + (e.className?.split?.(' ')[0] || ''))
  }
  const h = document.querySelector('header')
  if (h && [...h.children].some((c) => c.getBoundingClientRect().bottom > h.getBoundingClientRect().bottom + 1)) out.push('header content spills out of the fixed 78px header')
  return out
}
const SPACING = `* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }
p { margin-bottom: 2em !important; }`

const report = {}
async function targets(label, page, { min = 24 } = {}) {
  const t = await page.evaluate(TARGETS)
  // WCAG 2.5.8 spacing exception: an undersized target passes when a 24px circle centred on it
  // touches no other target and no other undersized target's circle.
  const R = 12
  const undersized = t.filter((x) => x.w < 24 || x.h < 24)
  const cx = (x) => x.x + x.w / 2,
    cy = (x) => x.y + x.h / 2
  const small = undersized.filter((u) => {
    for (const o of t) {
      if (o === u) continue
      const dx = Math.max(o.x - cx(u), 0, cx(u) - (o.x + o.w)),
        dy = Math.max(o.y - cy(u), 0, cy(u) - (o.y + o.h))
      if (Math.hypot(dx, dy) < R) return true
      if (o.w < 24 || o.h < 24) if (Math.hypot(cx(o) - cx(u), cy(o) - cy(u)) < 2 * R) return true
    }
    return false
  })
  const under44 = t.filter((x) => x.w < 44 || x.h < 44)
  report[label] = { total: t.length, under24: small, under44 }
  check(small.length === 0, 'target size >= 24x24 (2.5.8): ' + label + ' (' + t.length + ' targets)', small.map((x) => x.name + ' ' + x.w + 'x' + x.h).join('; '))
  suggest(under44.length === 0, 'target size >= 44x44 (2.5.5, AAA): ' + label, under44.map((x) => x.name + ' ' + x.w + 'x' + x.h).join('; '))
}
async function reflow(label, page) {
  const o = await page.evaluate(OVERFLOW)
  check(o.scrollW <= o.vw + 1 && o.wide.length === 0, 'no horizontal scroll or off-screen content: ' + label, o)
}
async function spacing(label, page) {
  const style = await page.addStyleTag({ content: SPACING })
  await sleep(150)
  const clipped = await page.evaluate(CLIPPED)
  await style.evaluate((n) => n.remove())
  check(clipped.length === 0, 'no clipped or overlapping text with WCAG text-spacing overrides (1.4.12): ' + label, clipped)
}

const cam = stillVideo('still')
const b = await launch(['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=' + cam])

// ===== desktop =============================================================
await step('desktop targets', async () => {
  const p = await openApp(b, { seeded: false, ctxOpts: { permissions: ['camera'] }, query: '?challenges=turn,smile' })
  await targets('desktop unverified landing', p)
  await p.getByRole('button', { name: /how it works/i }).click()
  await targets('desktop dialog open', p)
  await p.keyboard.press('Escape')
  await p.getByRole('button', { name: /open camera/i }).click()
  await p.locator('.steps li').first().waitFor({ timeout: 60000 })
  await targets('desktop enrollment live', p)
  const v = await openApp(b, { seeded: true })
  await targets('desktop verified landing', v)
  await upload(v, SAMPLE1)
  await reportReady(v)
  await targets('desktop single report', v)
})

// ===== mobile 360 ==========================================================
await step('mobile 360', async () => {
  const p = await openApp(b, { seeded: true, viewport: { width: 360, height: 740 }, ctxOpts: { isMobile: true, hasTouch: true } })
  await targets('mobile 360 verified landing', p)
  await reflow('mobile 360 landing', p)
  await upload(p, [SAMPLE1])
  await reportReady(p)
  await targets('mobile 360 single report', p)
  await reflow('mobile 360 report', p)
  // focus order vs visual order (the .manual block is moved with CSS order:3)
  const seq = await p.evaluate(() => {
    const sel = 'a[href],button:not([disabled]),input:not([disabled]):not([hidden]):not([type=hidden])'
    return [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length).map((e) => ({ n: (e.getAttribute('aria-label') || e.textContent || e.name).trim().slice(0, 30) || e.tagName, y: Math.round(e.getBoundingClientRect().top + scrollY) }))
  })
  console.log('     mobile tab order (y): ' + seq.map((s) => s.n + '@' + s.y).join(' > '))
  const back = seq.filter((s, i) => i && s.y < seq[i - 1].y - 30)
  check(back.length === 0, 'mobile report: keyboard focus order matches the visual order, no jump back up the page (2.4.3, CSS order:3 on .manual)', back.map((x) => x.n + '@' + x.y).join('; '))
  await spacing('mobile 360 report', p)
  // three photo compare: the ranking table must fit
  await p.getByRole('button', { name: /start over/i }).click()
  await p.getByRole('button', { name: 'Compare 3' }).click()
  await upload(p, [SAMPLE1, DEMO(2), pngOf(SAMPLE1, 'shot')])
  await reportReady(p, 240000)
  await reflow('mobile 360 compare-3', p)
  const tbl = await p.locator('table').evaluate((t) => ({ w: t.getBoundingClientRect().width, sw: t.scrollWidth, parent: t.parentElement.scrollWidth, vw: document.documentElement.clientWidth }))
  check(tbl.w <= tbl.vw + 1, 'compare table fits a 360 px screen', tbl)
})

// ===== reflow at 320 / 200% zoom ==========================================
await step('320px and 200% zoom', async () => {
  const p = await openApp(b, { seeded: true, viewport: { width: 320, height: 568 } })
  await reflow('320px landing (400% zoom of 1280)', p)
  await spacing('320px landing', p)
  await targets('320px landing', p)
  await upload(p, SAMPLE1)
  await reportReady(p)
  await reflow('320px report', p)
  await spacing('320px report', p)
  await p.getByRole('button', { name: /how it works/i }).click()
  await reflow('320px dialog', p)
  const w = await p.setViewportSize({ width: 640, height: 450 })
  await reflow('640x450 (200% zoom of 1280x900) report + dialog', p)
  const px = readFileSync(join(ROOT, 'style.css'), 'utf8')
  const pxSizes = (px.match(/font-size:\s*[\d.]+px/g) || []).length,
    remSizes = (px.match(/font-size:\s*[\d.]+r?em/g) || []).length
  suggest(remSizes > 0, 'font sizes use rem/em so the browser default-font-size setting scales the text (1.4.4): ' + pxSizes + ' px sizes vs ' + remSizes + ' rem/em', 'style.css')
})

// ===== motion =============================================================
await step('reduced motion', async () => {
  const p = await openApp(b, { seeded: true, ctxOpts: { reducedMotion: 'reduce' } })
  await upload(p, SAMPLE1)
  await p.locator('.progress').waitFor({ timeout: 20000 })
  const progress = await p.evaluate(() => document.getAnimations().map((a) => ({ name: a.animationName || a.transitionProperty, iter: a.effect.getComputedTiming().iterations })))
  const media = await p.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  check(media, 'harness: prefers-reduced-motion is emulated')
  const css = readFileSync(join(ROOT, 'style.css'), 'utf8')
  suggest(/prefers-reduced-motion/.test(css), 'style.css honours prefers-reduced-motion (spinner, rise-in and bar-grow animations keep running: ' + progress.length + ' animations while loading)', progress.slice(0, 5))
  await reportReady(p)
  await sleep(300)
  const bars = await p.evaluate(() => document.getAnimations().filter((a) => a.animationName === 'grow').length)
  suggest(bars === 0, 'bar "grow" animations are disabled when reduced motion is requested (' + bars + ' running)', bars)
})

// ===== forced colors ======================================================
await step('forced colors', async () => {
  const p = await openApp(b, { seeded: true, ctxOpts: { forcedColors: 'active' } })
  await upload(p, SAMPLE1)
  await reportReady(p)
  await sleep(1200)
  const r = await p.evaluate(() => {
    const bar = document.querySelector('.bar')
    const fill = bar.querySelector('i')
    const ring = document.querySelector('.ring')
    const rb = getComputedStyle(ring.querySelector('b'))
    return { track: getComputedStyle(bar).backgroundColor, fill: getComputedStyle(fill).backgroundColor, fillW: fill.getBoundingClientRect().width, ringImg: getComputedStyle(ring).backgroundImage.slice(0, 30), ringBold: rb.backgroundColor, ringText: rb.color }
  })
  console.log('     forced-colors: ' + JSON.stringify(r))
  await p.screenshot({ path: join(OUT, 'forced-colors-report.png'), fullPage: true })
  suggest(r.track !== r.fill, 'bar fill is distinguishable from its track in forced-colors mode (background-color is overridden: both are ' + r.fill + '); add a border or forced-color-adjust:none', r)
  const focus = await p.evaluate(() => {
    document.querySelector('button').focus()
    return getComputedStyle(document.activeElement).outlineStyle
  })
  check(focus !== 'none', 'focus outline survives forced-colors mode', focus)
})

await b.close()
saveJson()
function saveJson() {
  writeFileSync(join(OUT, 'layout.json'), JSON.stringify(report, null, 2))
}
finish('layout')

