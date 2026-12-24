// Pathological inputs, timed. Every case runs in a FRESH page (a frozen main
// thread only kills that page). Budget: a valid file must not freeze the tab for
// more than 30 s, and the 36 MP guard must answer instantly with its message.
//   no-face tiled rescan (9 tiles for normal frames, hundreds for extreme aspect)
//   36 MP exactly / 36 MP + 1 px, 20000x100, 100x20000, 36000x1000, six faces
import { launch, kill, openApp, makeImage, ANALYZE_TIMED, reporter, selfieRef, saveResult, sleep } from './_lib.mjs'

const R = reporter('pathological')
const ref = selfieRef()
const CAP = Number(process.env.CAP_MS || 150000)
const browser = await launch()
const out = {}

// Run one case in a fresh page; stall = longest rAF gap while it ran.
async function run(name, spec, { cap = CAP, withRef = true, warm = true } = {}) {
  const { ctx, page, errors } = await openApp(browser)
  try {
    if (warm) {
      // load all models first so only the case itself is measured
      await makeImage(page, { w: 600, h: 750, kind: 'photo', id: 'w' })
      await page.evaluate(ANALYZE_TIMED, { id: 'w', ref: withRef ? ref : null })
    }
    const t = Date.now()
    const made = await makeImage(page, spec)
    const buildMs = Date.now() - t
    await page.evaluate(() => {
      window.__gaps = []
      let last = performance.now()
      const tick = (n) => {
        window.__gaps.push(n - last)
        last = n
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    const job = page.evaluate(ANALYZE_TIMED, { id: spec.id, ref: withRef ? ref : null }).catch((e) => ({ ok: false, message: 'EVAL ' + e.message }))
    const r = await Promise.race([job, sleep(cap).then(() => null)])
    let res
    if (!r) {
      // is the tab alive at all?
      const alive = await Promise.race([page.evaluate(() => 1).then(() => true, () => false), sleep(5000).then(() => false)])
      res = { status: alive ? 'slow' : 'FROZEN', total: cap, ok: false }
    } else {
      const gaps = await page.evaluate(() => window.__gaps.slice().sort((a, b) => b - a)[0] | 0)
      res = { ...r, status: r.ok ? 'ok' : 'error', maxStallMs: gaps }
    }
    res.bytes = made.bytes
    res.buildMs = buildMs
    out[name] = res
    R.info(name, { status: res.status, total: res.total, stall: res.maxStallMs, count: res.count, tiled: res.tiled, msg: res.message, bytes: res.bytes })
    res.errors = errors.filter((e) => !/XNNPACK|odml/.test(e))
    return res
  } finally {
    await ctx.close().catch(() => {})
  }
}

try {
  // ---- the 36 MP guard ----
  const g1 = await run('guard-36MP-exact (6000x6000)', { w: 6000, h: 6000, kind: 'flat', id: 'g1', q: 0.5 }, { withRef: false })
  R.check(g1.ok, '6000x6000 (exactly 36 MP) is accepted', g1.message)
  const g2 = await run('guard-36MP+1row (6000x6001)', { w: 6000, h: 6001, kind: 'flat', id: 'g2', q: 0.5 }, { withRef: false })
  R.check(!g2.ok && /36 megapixels/.test(g2.message || ''), '6000x6001 is refused with the "resize to 36 megapixels" message', g2.message)
  R.check(g2.total < 5000, 'the guard answers fast (< 5 s, no model work done)', g2.total + ' ms')
  const g3 = await run('guard-100MP (10000x10000)', { w: 10000, h: 10000, kind: 'flat', id: 'g3', q: 0.3 }, { withRef: false })
  R.check(!g3.ok && /36 megapixels/.test(g3.message || ''), '100 MP photo refused with the guard message', g3.message)
  R.check(g3.total < 8000, '100 MP guard answers in < 8 s', g3.total + ' ms')

  // ---- no-face tiled rescan on normal shapes ----
  const f1 = await run('noface-1MP flat 1000x1000', { w: 1000, h: 1000, kind: 'flat', id: 'f1' })
  R.check(f1.ok && f1.tiled && f1.count === 0, 'no-face photo: tiled rescan runs and reports 0 faces', f1)
  R.check(f1.total < 10000, 'no-face 1 MP photo (9 tiles) < 10 s', f1.total + ' ms')
  const f2 = await run('noface-12MP noise 4000x3000', { w: 4000, h: 3000, kind: 'noise', id: 'f2' })
  R.check(f2.ok && f2.total < 30000, 'no-face 12 MP photo < 30 s', f2.total + ' ms')
  const f3 = await run('noface-36MP noise 6000x6000', { w: 6000, h: 6000, kind: 'noise', id: 'f3', q: 0.5 })
  R.check(f3.ok && f3.total < 30000, 'no-face 36 MP photo < 30 s', f3.total + ' ms')
  R.check((f3.maxStallMs || 0) < 15000, 'no-face 36 MP photo does not freeze the tab > 15 s', f3.maxStallMs + ' ms')
  const f4 = await run('panorama-27MP flat 9000x3000', { w: 9000, h: 3000, kind: 'flat', id: 'f4', q: 0.5 })
  R.check(f4.ok && f4.total < 30000, 'no-face 27 MP panorama (3:1, ~33 tiles) < 30 s', f4.total + ' ms')

  // ---- extreme aspect ratios: tile count explodes with 1 / short-edge ----
  const e0 = await run('extreme-aspect 2000x100 (20:1)', { w: 2000, h: 100, kind: 'flat', id: 'e0' })
  const e1 = await run('extreme-aspect 8000x100 (80:1)', { w: 8000, h: 100, kind: 'flat', id: 'e1' })
  R.info('tile-cost scaling', { '2000x100 ms': e0.total, '8000x100 ms': e1.total })
  const e2 = await run('extreme-aspect 20000x100 (2 MP)', { w: 20000, h: 100, kind: 'flat', id: 'e2' })
  R.check(e2.status === 'ok' || e2.status === 'error', '20000x100 image finishes (ok or a clean error)', e2.status + ' after ' + e2.total + ' ms')
  R.check(e2.total < 30000, '20000x100 image: analysis < 30 s (tiled rescan must be bounded)', e2.total + ' ms, stall ' + e2.maxStallMs)
  R.check(e2.status !== 'FROZEN', '20000x100 image does not hang the tab', e2.status)
  const e3 = await run('extreme-aspect 100x20000', { w: 100, h: 20000, kind: 'flat', id: 'e3' })
  R.check(e3.total < 30000, '100x20000 image: analysis < 30 s', e3.total + ' ms')
  const e4 = await run('extreme-aspect 36000x1000 (36 MP)', { w: 36000, h: 1000, kind: 'flat', id: 'e4', q: 0.5 })
  R.check(e4.total < 30000, '36000x1000 (36 MP): analysis < 30 s', e4.total + ' ms')

  // ---- crowds ----
  const c6 = await run('six faces 2400x1600 grid', { w: 2400, h: 1600, kind: 'grid', faces: 6, id: 'c6' })
  R.check(c6.ok && c6.count >= 2, 'six-face photo analysed, reported as a group', { count: c6.count, total: c6.total })
  R.check(c6.total < 15000, 'six-face photo (<= 4 face prints) < 15 s', c6.total + ' ms')
  const c9 = await run('nine faces 3000x3000 grid', { w: 3000, h: 3000, kind: 'grid', faces: 9, id: 'c9' })
  R.check(c9.ok && c9.total < 20000, 'nine-face photo < 20 s (landmarker caps at 6 faces)', { count: c9.count, total: c9.total })
  for (const [k, v] of Object.entries(out)) if (v.errors?.length) R.check(false, k + ': no page errors', v.errors)
} finally {
  await kill(browser)
}
saveResult('pathological', out)
R.done()
