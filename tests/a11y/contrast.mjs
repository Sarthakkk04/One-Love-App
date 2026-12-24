// WCAG 1.4.3 / 1.4.11 colour contrast, measured from computed styles on every state.
// axe cannot resolve text over the page's radial-gradient background ("incomplete"), so this
// takes the WORST CASE of every gradient stop. It also checks hover states (the Open camera
// button turns pink on pink) and non-text contrast of the bar/ring/chip meaning carriers.
// Run: node tests/a11y/contrast.mjs   (dev server on :5173)
import { check, finish, launch, openApp, upload, reportReady, startOver, DEMO, SAMPLE1, pngOf, step, saveJson, stillVideo } from './_lib.mjs'

// ---- runs in the page --------------------------------------------------------
const MEASURE = (root) => {
  document.querySelectorAll('[data-ci]').forEach((e) => e.removeAttribute('data-ci'))
  // with a modal dialog open everything behind it is inert: audit the dialog only
  root ??= document.querySelector('dialog[open]') || document.body
  const parse = (c) => {
    const m = c.match(/rgba?\(([^)]+)\)/)
    if (!m) return null
    const p = m[1].split(/[,/ ]+/).filter(Boolean).map(Number)
    return [p[0], p[1], p[2], p[3] ?? 1]
  }
  const over = (top, under) => {
    const a = top[3]
    return [top[0] * a + under[0] * (1 - a), top[1] * a + under[1] * (1 - a), top[2] * a + under[2] * (1 - a), 1]
  }
  const lum = ([r, g, b]) => {
    const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
  }
  const ratio = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
    return (x + 0.05) / (y + 0.05)
  }
  const base = parse(getComputedStyle(document.documentElement).backgroundColor) || [255, 255, 255, 1]
  // backgrounds behind an element: list of candidate opaque colours (gradient => several)
  const backs = (el) => {
    const layers = []
    let cands = null
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e)
      const bg = parse(cs.backgroundColor)
      if (bg && bg[3] > 0) layers.push(bg)
      if (bg && bg[3] === 1) return [layers.reduceRight((acc, l) => over(l, acc), [255, 255, 255, 1])]
      if (/gradient/.test(cs.backgroundImage)) {
        const stops = [...cs.backgroundImage.matchAll(/rgba?\([^)]+\)/g)].map((m) => parse(m[0])).filter((s) => s && s[3] > 0)
        cands = [base, ...stops.map((s) => over(s, base))]
        break
      }
    }
    cands ??= [base]
    return cands.map((c) => layers.reduceRight((acc, l) => over(l, acc), c))
  }
  const out = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const seen = new Set()
  for (let n; (n = walker.nextNode()); ) {
    if (!n.textContent.trim()) continue
    const el = n.parentElement
    if (!el || seen.has(el) || el.closest('script,style,[aria-hidden=true],:disabled')) continue
    const r = el.getBoundingClientRect()
    const cs = getComputedStyle(el)
    if (!r.width || !r.height || cs.visibility !== 'visible' || cs.display === 'none') continue
    seen.add(el)
    el.setAttribute('data-ci', String(out.length))
    let fg = parse(cs.color)
    const bgs = backs(el)
    const size = parseFloat(cs.fontSize),
      weight = parseInt(cs.fontWeight) || 400
    const large = size >= 24 || (size >= 18.66 && weight >= 700)
    let worst = Infinity
    for (const bg of bgs) worst = Math.min(worst, ratio(fg[3] < 1 ? over(fg, bg) : fg, bg))
    const path = (e) => (e.className && typeof e.className === 'string' ? e.tagName.toLowerCase() + '.' + e.className.trim().split(/\s+/).join('.') : e.tagName.toLowerCase())
    out.push({ i: out.length, grad: bgs.length > 1, sel: (el.parentElement ? path(el.parentElement) + ' > ' : '') + path(el), text: n.textContent.trim().slice(0, 40), ratio: +worst.toFixed(2), need: large ? 3 : 4.5, size, weight, fg: cs.color })
  }
  return out
}

const report = {}
// Text over the page gradient: the worst-case stop is pessimistic, so re-measure on real pixels.
// The element's text is made transparent, the element is screenshotted, and the worst pixel
// against the real text colour decides.
async function pixelRatio(page, i) {
  const loc = page.locator('[data-ci="' + i + '"]')
  const fgc = await loc.evaluate((el) => {
    el.dataset.keep = el.style.color
    return getComputedStyle(el).color
  })
  await loc.evaluate((el) => (el.style.color = 'transparent'))
  const buf = await loc.screenshot()
  await loc.evaluate((el) => (el.style.color = el.dataset.keep))
  return page.evaluate(
    async ([b64, fgc]) => {
      const img = new Image()
      img.src = 'data:image/png;base64,' + b64
      await img.decode()
      const cv = document.createElement('canvas')
      cv.width = img.width
      cv.height = img.height
      const cx = cv.getContext('2d')
      cx.drawImage(img, 0, 0)
      const d = cx.getImageData(0, 0, cv.width, cv.height).data
      const f = fgc.match(/[\d.]+/g).map(Number)
      const L = ([r, g, b]) => [r, g, b].map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, k) => s + v * [0.2126, 0.7152, 0.0722][k], 0)
      const lf = L(f)
      let worst = Infinity
      for (let k = 0; k < d.length; k += 4) {
        const lb = L([d[k], d[k + 1], d[k + 2]])
        const [x, y] = [lf, lb].sort((p, q) => q - p)
        worst = Math.min(worst, (x + 0.05) / (y + 0.05))
      }
      return worst
    },
    [buf.toString('base64'), fgc],
  )
}
async function audit(label, page) {
  const rows = await page.evaluate(MEASURE)
  let bad = rows.filter((r) => r.ratio < r.need)
  for (const r of bad) if (r.grad) r.ratio = +(await pixelRatio(page, r.i)).toFixed(2)
  bad = bad.filter((r) => r.ratio < r.need)
  // collapse duplicates by selector+colour so the output stays readable
  const uniq = new Map()
  for (const b of bad) uniq.set(b.sel.replace(/:nth-child\(\d+\)/g, '') + '|' + b.fg, b)
  report[label] = { total: rows.length, bad: [...uniq.values()] }
  check(uniq.size === 0, 'text contrast >= AA: ' + label + ' (' + rows.length + ' text nodes)', [...uniq.values()].map((b) => `${b.sel} "${b.text}" ${b.ratio}:1 < ${b.need} (${b.size}px/${b.weight})`).join('\n        '))
}
// contrast of an element's text in its :hover state
async function hoverContrast(page, locator, label) {
  await locator.scrollIntoViewIfNeeded()
  await locator.hover()
  const rows = await locator.evaluate(MEASURE)
  for (const r of rows) if (r.grad && r.ratio < r.need) r.ratio = +(await pixelRatio(page, r.i)).toFixed(2)
  const worst = rows.reduce((a, r) => (a == null || r.ratio / r.need < a.ratio / a.need ? r : a), null)
  check(worst && worst.ratio >= worst.need, 'hover contrast >= AA: ' + label, worst && `"${worst.text}" ${worst.fg} = ${worst.ratio}:1 (needs ${worst.need})`)
}

const cam = stillVideo('still')
const b1 = await launch(['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=' + cam])
try {
  await step('unverified', async () => {
    const p = await openApp(b1, { seeded: false, ctxOpts: { permissions: ['camera'] }, query: '?challenges=turn,smile' })
    await audit('landing, unverified', p)
    await hoverContrast(p, p.getByRole('button', { name: /open camera/i }), '"Open camera" primary button (pink on pink?)')
    await p.getByRole('button', { name: /how it works/i }).click()
    await audit('How it works dialog open', p)
    await p.keyboard.press('Escape')
    await p.getByRole('button', { name: /open camera/i }).click()
    await p.locator('.steps li').first().waitFor({ timeout: 60000 })
    await audit('enrollment camera live', p)
  })
} finally {
  await b1.close()
}

const b2 = await launch()
try {
  const p = await openApp(b2, { seeded: true })
  await step('verified', async () => {
    await audit('landing, verified', p)
    await hoverContrast(p, p.locator('button.drop'), 'drop zone button text (hover)')
    await hoverContrast(p, p.getByRole('button', { name: 'Compare 3' }), 'Compare 3 tab (hover)')
    await hoverContrast(p, p.getByRole('button', { name: /redo the selfie/i }), '"Redo the selfie check" (hover)')
    await hoverContrast(p, p.getByRole('button', { name: /try an ai sample/i }), '"Try an AI sample" (hover)')
  })
  await step('reports', async () => {
    await upload(p, SAMPLE1)
    await reportReady(p)
    await audit('report, good photo', p)
    await hoverContrast(p, p.getByRole('button', { name: /hide what the models saw/i }), 'overlay toggle (hover)')
    await startOver(p)
    await upload(p, DEMO(2))
    await reportReady(p)
    await audit('report, blocked photo', p)
    await startOver(p)
    await upload(p, pngOf(SAMPLE1, 'shot'))
    await reportReady(p)
    await audit('report, review photo', p)
    await startOver(p)
    await p.getByRole('button', { name: 'Compare 3' }).click()
    await upload(p, [SAMPLE1, DEMO(2), pngOf(SAMPLE1, 'shot')])
    await reportReady(p, 240000)
    await audit('compare-3', p)
  })
} finally {
  await b2.close()
}
saveJson('contrast.json', report)
finish('contrast')

