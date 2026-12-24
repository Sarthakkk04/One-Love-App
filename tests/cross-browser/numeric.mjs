// Same image, every engine: compare the raw measurements (window.__analyze) and
// the policy result (score.js evaluate) for drift. Canvas colour handling,
// image decoding, JPEG scaling and WASM/GPU paths differ between engines.
//   node tests/cross-browser/numeric.mjs   (dev server on :5173)
// Failing conditions: score drift > 0.6, a different match decision, a different
// face count / panel count / AI-mark result, or face-descriptor drift that
// would flip the match decision (0.45 / 0.55).
import { launchAll, openApp, fixtures, bytes, check, finish, step, note, SAMPLE0, SAMPLE1, SAMPLE2, DEMO, SELFIE } from './_lib.mjs'
import { evaluate, IDENTITY } from '../../score.js'

const engines = await launchAll()
const files = {
  sample0: SAMPLE0,
  sample1: SAMPLE1,
  sample2: SAMPLE2,
  demo1: DEMO(1),
  demo2: DEMO(2),
  demo3: DEMO(3),
  demo4: DEMO(4),
  demo5: DEMO(5),
  demo6: DEMO(6),
}
const mimeOf = (f) => (f.endsWith('.png') ? 'image/png' : 'image/jpeg')
const KEYS = ['count', 'bgPeople', 'agree', 'panels', 'size', 'cx', 'cy', 'detail', 'hi', 'range', 'busy', 'clipped', 'balance', 'yaw', 'pitch', 'roll', 'smile', 'blink', 'eyeRatio', 'confidence']
const decision = (d) => (d == null ? 'none' : d <= IDENTITY.MATCH ? 'match' : d > IDENTITY.MISMATCH ? 'mismatch' : 'weak')
const all = {} // engine -> file -> metrics

for (const e of engines) {
  await step(e.name, async () => {
    const page = await openApp(e.browser)
    await page.waitForFunction(() => window.__analyze && window.__prints, null, { timeout: 60000 })
    const fx = await fixtures(page)
    const list = { ...files, collage: fx.collage }
    all[e.name] = {}
    for (const [label, f] of Object.entries(list)) {
      const m = await page.evaluate(
        async ([b64, mime, ref]) => {
          const arr = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
          const mm = await window.__analyze(URL.createObjectURL(new Blob([arr], { type: mime })), () => {}, ref)
          delete mm.overlay
          return mm
        },
        [bytes(f).toString('base64'), mimeOf(f), SELFIE.descriptors],
      )
      all[e.name][label] = { ...m, score: evaluate(m, {}).score, role: evaluate(m, {}).role, ids: evaluate(m, {}).integrity.signals.map((s) => s.id).join(',') }
    }
    check(true, e.name + ': analysed ' + Object.keys(list).length + ' images')
    await page.context().close()
  })
}

const names = Object.keys(all)
const table = []
if (names.length > 1) {
  const base = names[0]
  for (const label of Object.keys(all[base])) {
    const rows = names.map((n) => all[n][label])
    const scores = rows.map((r) => r.score)
    const spread = +(Math.max(...scores) - Math.min(...scores)).toFixed(2)
    check(spread <= 0.6, 'score drift <= 0.6 for ' + label + ' (' + names.map((n, i) => n + '=' + scores[i]).join(' ') + ')', { spread })
    check(new Set(rows.map((r) => r.role)).size === 1, 'same role for ' + label, names.map((n, i) => n + '=' + rows[i].role))
    check(new Set(rows.map((r) => r.count)).size === 1, 'same face count for ' + label, names.map((n, i) => n + '=' + rows[i].count))
    check(new Set(rows.map((r) => r.panels)).size === 1, 'same collage panel count for ' + label, names.map((n, i) => n + '=' + rows[i].panels))
    check(new Set(rows.map((r) => r.ids)).size === 1, 'same integrity signals for ' + label, names.map((n, i) => n + '=' + rows[i].ids))
    check(new Set(rows.map((r) => r.source)).size === 1, 'same detector path (landmarker / blaze-only) for ' + label, names.map((n, i) => n + '=' + rows[i].source))
    const ds = rows.map((r) => r.identity?.distance ?? null)
    check(new Set(ds.map(decision)).size === 1, 'same selfie-match decision for ' + label + ' (' + names.map((n, i) => n + '=' + (ds[i] == null ? 'n/a' : ds[i].toFixed(3))).join(' ') + ')', ds)
    const nums = ds.filter((d) => d != null)
    if (nums.length > 1) {
      const dd = Math.max(...nums) - Math.min(...nums)
      check(dd < 0.1, 'descriptor distance drift < 0.1 for ' + label, { dd: +dd.toFixed(4) })
    }
    // report the biggest relative drift of every raw measurement
    const worst = KEYS.map((k) => {
      const v = rows.map((r) => r[k]).filter((x) => typeof x === 'number')
      if (v.length < 2) return null
      const rel = (Math.max(...v) - Math.min(...v)) / (Math.max(...v.map(Math.abs)) || 1)
      return { k, rel, v }
    })
      .filter(Boolean)
      .sort((a, b) => b.rel - a.rel)[0]
    if (worst) note('largest raw drift for ' + label + ': ' + worst.k + ' ' + (worst.rel * 100).toFixed(1) + '% ' + JSON.stringify(worst.v.map((x) => +x.toFixed(3))))
  }
}
for (const e of engines) await e.browser.close()
finish('cross-browser numeric')
