// Responsive layout, print layout and media-preference behaviour (dark, forced
// colours, reduced motion), plus console / network hygiene across the flows.
// Screens are written to the OS temp dir (os.tmpdir()/datepe-ui-e2e/layout-*.png).
// Run: node tests/ui/layout.mjs   (dev server on :5173, or DATEPE_URL=...)
import { check, finish, step, launch, openApp, fixtures, input, resultsReady, unexpected, sleep, shot, overflowers, horizontalOverflow } from './_lib.mjs'

const VIEWPORTS = [320, 360, 390, 768, 1024, 1440, 2560]

const b = await launch()
const pages = []

// Text boxes that overlap another text box (neither contains the other), and
// boxes whose own content is clipped by overflow:hidden.
const textProblems = (page) =>
  page.evaluate(() => {
    const vis = (el) => {
      const cs = getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) return false
      for (let p = el; p && p !== document.body; p = p.parentElement) if (getComputedStyle(p).display === 'none') return false
      return true
    }
    const leaves = []
    for (const el of document.querySelectorAll('main *, header *')) {
      if (el.closest('svg') || el.closest('dialog:not([open])')) continue
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
      if (!own || !vis(el)) continue
      const r = el.getBoundingClientRect()
      if (r.width < 2 || r.height < 2) continue
      leaves.push({ el, r })
    }
    const overlaps = []
    for (let i = 0; i < leaves.length; i++)
      for (let j = i + 1; j < leaves.length; j++) {
        const a = leaves[i],
          c = leaves[j]
        if (a.el.contains(c.el) || c.el.contains(a.el)) continue
        const w = Math.min(a.r.right, c.r.right) - Math.max(a.r.left, c.r.left)
        const h = Math.min(a.r.bottom, c.r.bottom) - Math.max(a.r.top, c.r.top)
        if (w > 3 && h > 3) overlaps.push(a.el.tagName + '"' + a.el.textContent.trim().slice(0, 24) + '" x ' + c.el.tagName + '"' + c.el.textContent.trim().slice(0, 24) + '"')
      }
    const clipped = []
    for (const { el } of leaves) {
      for (let p = el; p && p !== document.body; p = p.parentElement) {
        const cs = getComputedStyle(p)
        if (['hidden', 'clip'].includes(cs.overflowX) && p.scrollWidth > p.clientWidth + 2) {
          clipped.push(p.tagName.toLowerCase() + '.' + p.className + ' ' + p.scrollWidth + '>' + p.clientWidth + ' "' + el.textContent.trim().slice(0, 30) + '"')
          break
        }
      }
      const cs = getComputedStyle(el)
      if (cs.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth + 1) clipped.push('ellipsis ' + el.textContent.trim().slice(0, 30))
    }
    return { overlaps: [...new Set(overlaps)].slice(0, 6), clipped: [...new Set(clipped)].slice(0, 6) }
  })

const tapTargets = (page) =>
  page.evaluate(() => {
    const out = []
    for (const el of document.querySelectorAll('button, a, input:not([hidden]), label')) {
      const cs = getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden' || el.closest('dialog:not([open])') || el.hidden) continue
      const r = el.getBoundingClientRect()
      if (r.width && r.height && (r.height < 24 || r.width < 24) && el.type !== 'checkbox') out.push(el.tagName + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) + ' ' + (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 20))
    }
    return out.slice(0, 6)
  })

async function scenario(name, make) {
  const page = await openApp(b, { viewport: { width: 1280, height: 900 } })
  pages.push(page)
  page.scenario = name
  await make(page)
  return page
}

let f
const upload = await scenario('upload', async (p) => {
  f = await fixtures(p)
})
const single = await scenario('single', async (p) => {
  await input(p).setInputFiles(f.sample1)
  await resultsReady(p)
})
const three = await scenario('compare3', async (p) => {
  await p.getByRole('button', { name: /compare 3/i }).click()
  await input(p).setInputFiles([f.sample1, f.stranger, f.collage])
  await resultsReady(p)
})
const errored = await scenario('error', async (p) => {
  await input(p).setInputFiles(f.txt).catch(() => {})
  await p.getByRole('alert').waitFor()
})
// a long, unbroken verdict/error string must not break the layout
await step('sanity: scenarios reached', async () => {
  check((await single.locator('article.active').count()) === 1, 'single report visible')
  check((await three.locator('.ranking button').count()) === 3, 'three ranking buttons')
  check(/Use JPEG|Choose one/.test(await errored.getByRole('alert').innerText()), 'error alert shown for a .txt')
})

for (const w of VIEWPORTS) {
  for (const page of [upload, single, three, errored]) {
    await step('viewport ' + w + ' ' + page.scenario, async () => {
      await page.setViewportSize({ width: w, height: 900 })
      await sleep(250)
      const o = await horizontalOverflow(page)
      check(o.sw <= o.cw + 1 && o.bw <= o.cw + 1, `[${w}] ${page.scenario}: no horizontal scroll`, o)
      const ov = await overflowers(page)
      check(ov.length === 0, `[${w}] ${page.scenario}: nothing sticks out past the right edge`, ov)
      const t = await textProblems(page)
      check(t.overlaps.length === 0, `[${w}] ${page.scenario}: no overlapping text boxes`, t.overlaps)
      check(t.clipped.length === 0, `[${w}] ${page.scenario}: no clipped or ellipsised text`, t.clipped)
      if (w <= 390) {
        const tt = await tapTargets(page)
        check(tt.length === 0, `[${w}] ${page.scenario}: tap targets are at least 24px`, tt)
      }
      if ([320, 768, 1440, 2560].includes(w)) await page.screenshot({ path: shot(`layout-${page.scenario}-${w}`), fullPage: true })
    })
  }
}

await step('compare table and ranking at 320', async () => {
  await three.setViewportSize({ width: 320, height: 800 })
  await sleep(200)
  const r = await three.evaluate(() => {
    const t = document.querySelector('.verdicts table').getBoundingClientRect()
    const btn = [...document.querySelectorAll('.ranking button')].map((e) => Math.round(e.getBoundingClientRect().width))
    return { right: Math.round(t.right), left: Math.round(t.left), W: document.documentElement.clientWidth, btn }
  })
  check(r.right <= r.W && r.left >= 0, 'compare table fits in 320px', r)
  check(r.btn.every((x) => x >= 60), 'ranking thumbnails not squashed at 320', r.btn)
})

await step('2560 wide: content is capped, not stretched edge to edge', async () => {
  await single.setViewportSize({ width: 2560, height: 1200 })
  const m = await single.evaluate(() => Math.round(document.querySelector('main').getBoundingClientRect().width))
  check(m <= 1500, 'main column is <= 1500px wide on 2560', m)
})

// ---------------- print -------------------------------------------------------
async function printCheck(page, label, maxPages) {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.emulateMedia({ media: 'print' })
  await sleep(300)
  const hidden = await page.evaluate(() => {
    const vis = (s) => [...document.querySelectorAll(s)].filter((e) => getComputedStyle(e).display !== 'none').length
    return { nav: vis('nav'), manual: vis('.manual'), toggle: vis('.toggle'), footer: vis('footer'), headerBtn: vis('header > button'), activeOnly: vis('article') }
  })
  check(hidden.nav === 0 && hidden.manual === 0 && hidden.toggle === 0 && hidden.headerBtn === 0, `${label}: print hides nav, checkboxes, toggles, How-it-works button`, hidden)
  // Printable width of A4 with 9mm margins = 192mm = 726 CSS px
  await page.setViewportSize({ width: 726, height: 1000 })
  await sleep(300)
  const o = await horizontalOverflow(page)
  check(o.sw <= 727, `${label}: print layout does not overflow the A4 printable width`, o)
  const ov = await overflowers(page)
  check(ov.length === 0, `${label}: print: nothing sticks out`, ov)
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true })
  const pageCount = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length
  check(pageCount >= 1 && pageCount <= maxPages, `${label}: PDF is ${pageCount} page(s), expected <= ${maxPages}`, pageCount)
  const vis = await page.evaluate(() => [...document.querySelectorAll('article')].map((a) => getComputedStyle(a).display))
  console.log(`   ${label}: article display in print = ${JSON.stringify(vis)}`)
  await page.emulateMedia({ media: null })
  return { pageCount, vis }
}
await step('print single', async () => {
  const r = await printCheck(single, 'single', 3)
  check(r.vis.every((d) => d !== 'none'), 'single: the report is printed (not display:none)', r.vis)
})
await step('print compare3: every photo report is printed, not only the selected one', async () => {
  const r = await printCheck(three, 'compare3', 12)
  // The on-screen view shows one report at a time. A "Print / Save PDF" of a ranking should
  // not silently omit two of the three reports.
  check(r.vis.filter((d) => d !== 'none').length === 3, 'compare3: all 3 reports are in the printout', r.vis)
})

// ---------------- media preferences ----------------------------------------------
const lum = (rgb) => {
  const [r, g, b2] = rgb.map((v) => {
    v /= 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b2
}
const contrast = (a, c) => {
  const [x, y] = [lum(a), lum(c)].sort((m, n) => n - m)
  return (x + 0.05) / (y + 0.05)
}
const sample = (page) =>
  page.evaluate(() => {
    const rgb = (s) => (s.match(/[\d.]+/g) || []).slice(0, 4).map(Number)
    const bg = (el) => {
      for (let e = el; e; e = e.parentElement) {
        const c = rgb(getComputedStyle(e).backgroundColor)
        if (c.length === 3 || (c.length === 4 && c[3] > 0.9)) return c.slice(0, 3)
      }
      return [255, 255, 255]
    }
    const out = {}
    for (const [k, sel] of Object.entries({ h2: 'article.active h2', body: '.caption', factor: '.factor b', chip: '.chip', btn: 'nav button', headline: '.headline' })) {
      const el = document.querySelector(sel)
      if (el) out[k] = { fg: rgb(getComputedStyle(el).color).slice(0, 3), bg: bg(el) }
    }
    return out
  })

await step('dark colour scheme: text stays readable', async () => {
  await single.emulateMedia({ colorScheme: 'dark' })
  await sleep(200)
  const s = await sample(single)
  for (const [k, v] of Object.entries(s)) check(contrast(v.fg, v.bg) >= 4.5, `dark: ${k} contrast >= 4.5`, { ...v, ratio: +contrast(v.fg, v.bg).toFixed(2) })
  await single.screenshot({ path: shot('layout-single-dark'), fullPage: true })
  const cs = await single.evaluate(() => getComputedStyle(document.documentElement).colorScheme)
  console.log('   (info) html color-scheme =', cs)
  await single.emulateMedia({ colorScheme: null })
})

await step('forced-colors: controls and the score stay visible', async () => {
  await single.emulateMedia({ forcedColors: 'active' })
  await sleep(300)
  const r = await single.evaluate(() => {
    const el = (s) => document.querySelector(s)
    const ring = el('.ring b'),
      bar = el('.bar i')
    return {
      ringText: ring && ring.textContent,
      ringColor: ring && getComputedStyle(ring).color,
      ringBg: ring && getComputedStyle(ring.parentElement).backgroundImage.slice(0, 60),
      barBg: bar && getComputedStyle(bar).backgroundColor,
      barCanvas: bar && getComputedStyle(bar.parentElement).backgroundColor,
      barW: bar && Math.round(bar.getBoundingClientRect().width),
      focusOutline: (() => {
        el('nav button').focus()
        const cs = getComputedStyle(el('nav button'))
        return cs.outlineStyle + ' ' + cs.outlineWidth
      })(),
    }
  })
  check(r.ringText && /\d/.test(r.ringText), 'forced-colors: score number still rendered', r)
  check(!/none/.test(r.focusOutline), 'forced-colors: focus indicator is not removed', r.focusOutline)
  // In forced-colors mode, background colours are replaced by Canvas: a bar fill whose only visual is
  // background-color then blends into its track. Values are still printed beside each bar.
  if (r.barBg === r.barCanvas) console.log('   (info) bar fill and track resolve to the same colour in forced-colors:', r.barBg)
  await single.screenshot({ path: shot('layout-single-forced'), fullPage: true })
  await single.emulateMedia({ forcedColors: null })
})

await step('prefers-reduced-motion: decorative animation stops', async () => {
  await single.emulateMedia({ reducedMotion: 'reduce' })
  await sleep(200)
  const r = await single.evaluate(() =>
    [...document.querySelectorAll('.bar i, article, .ring, .hero *')].map((e) => {
      const cs = getComputedStyle(e)
      return { n: e.tagName + '.' + e.className, a: cs.animationName, d: cs.animationDuration, t: cs.transitionDuration }
    }).filter((x) => x.a !== 'none' || /[1-9]/.test(x.t.replace(/0(\.0+)?s/g, ''))),
  )
  check(r.length === 0, 'reduced motion: no running animations/transitions on bars, cards, ring (style.css has no prefers-reduced-motion rule)', r.slice(0, 4))
  await single.emulateMedia({ reducedMotion: null })
  // The busy spinner on the upload screen
  const sp = await upload.evaluate(() => 'matchMedia' in window && getComputedStyle(document.body).animationName)
  void sp
})

await step('zoom 200% / large text: no horizontal scroll at 1280 CSS px with zoom', async () => {
  // emulate 200% browser zoom at a 1280px window = 640 CSS px layout
  await single.setViewportSize({ width: 640, height: 800 })
  const o = await horizontalOverflow(single)
  check(o.sw <= o.cw + 1, '200% zoom (640px layout) has no horizontal scroll', o)
  await single.setViewportSize({ width: 320, height: 800 })
  const o2 = await horizontalOverflow(single)
  check(o2.sw <= o2.cw + 1, '400% zoom (320px layout) has no horizontal scroll', o2)
})

// ---------------- hygiene -----------------------------------------------------
await step('console and network hygiene across all scenarios', async () => {
  for (const page of pages) {
    const u = unexpected(page)
    check(u.errors.length === 0, `${page.scenario}: no unexpected console errors`, u.errors.slice(0, 3))
    check(u.warnings.length === 0, `${page.scenario}: no unexpected console warnings`, u.warnings.slice(0, 3))
    check(u.pageErrors.length === 0, `${page.scenario}: no uncaught page errors`, u.pageErrors.slice(0, 3))
    check(page.log.external.length === 0, `${page.scenario}: zero external requests`, page.log.external.slice(0, 3))
    const failed = page.log.failed.filter((x) => !/\/api\//.test(x) && !/ERR_ABORTED/.test(x))
    check(failed.length === 0, `${page.scenario}: no failed requests`, failed.slice(0, 3))
  }
})

await b.close()
finish('layout')
