// Cold start + warm time per photo size, per stage. Dev server (see _lib APP_URL).
//   node tests/perf/timing.mjs          GPU (default Chrome flags)
//   node tests/perf/timing.mjs --cpu    Chrome with --disable-gpu (software WebGL)
// Cold = first analyze() in a brand new browser context, WITH a selfie reference
// (the real flow for every non-sample photo). Budget: nothing a normal photo does
// may take more than 30 s once warm, and the cold start should stay under 30 s.
import { launch, kill, openApp, makeImage, ANALYZE_TIMED, reporter, selfieRef, saveResult, sleep } from './_lib.mjs'

const cpu = process.argv.includes('--cpu')
const R = reporter('timing' + (cpu ? '-cpu' : ''))
const ref = selfieRef()
const browser = await launch({ cpuOnly: cpu })
const out = { cpu, cold: null, warm: {} }
try {
  const { page, errors } = await openApp(browser)
  R.info('page', await page.evaluate(() => ({ cores: navigator.hardwareConcurrency, mem: navigator.deviceMemory })))
  await makeImage(page, { w: 1000, h: 1250, kind: 'photo', id: 'cold' })
  // ---- cold ----
  const cold = await page.evaluate(ANALYZE_TIMED, { id: 'cold', ref })
  out.cold = cold
  R.info('COLD first analyze (landmarker+blaze init, nsfw load, face-api load)', cold)
  R.check(cold.ok && cold.count === 1, 'cold analyze succeeds and finds the face', cold.message)
  R.check(cold.total < 30000, 'cold first analyze < 30 s', cold.total + ' ms')
  const slow = cold.stages.filter(([, ms]) => ms > 10000)
  R.check(slow.length === 0, 'no single cold stage > 10 s (blocks the progress UI)', slow)

  // ---- warm, by megapixels ----
  const sizes = [
    ['0.3MP', 548, 548],
    ['1MP', 1000, 1000],
    ['4MP', 2000, 2000],
    ['12MP', 4000, 3000],
    ['36MP', 6000, 6000],
  ]
  for (const [label, w, h] of sizes) {
    const t = Date.now()
    const made = await makeImage(page, { w, h, kind: 'photo', id: label, q: 0.7 })
    const runs = []
    for (let i = 0; i < (w * h > 1e7 ? 2 : 3); i++) runs.push(await page.evaluate(ANALYZE_TIMED, { id: label, ref }))
    const best = runs.reduce((a, b) => (b.total < a.total ? b : a))
    out.warm[label] = { bytes: made.bytes, best }
    R.info(`warm ${label} (${(made.bytes / 1048576).toFixed(1)} MB jpeg, build ${Date.now() - t} ms)`, { totals: runs.map((r) => r.total), stages: best.stages })
    R.check(runs.every((r) => r.ok), `${label}: analyze succeeds`, runs.map((r) => r.message))
    R.check(best.total < 30000, `${label}: warm analyze < 30 s`, best.total + ' ms')
    if (w * h <= 4e6) R.check(best.total < 8000, `${label}: warm analyze < 8 s (interactive feel)`, best.total + ' ms')
    await page.evaluate((k) => URL.revokeObjectURL(window.__imgs[k].url), label)
  }
  R.check(errors.filter((e) => !/XNNPACK/.test(e)).length === 0, 'no page errors', errors)
} finally {
  await kill(browser)
}
console.log('saved', saveResult('timing' + (cpu ? '-cpu' : ''), out))
R.done()
