// Moderation (NSFWJS) consistency across engines. The "sexy" probability feeds a
// review signal at >= 0.8 (score.js), so a borderline photo must not flip
// between "clear" and "review" just because the user picked a different browser.
//   node tests/cross-browser/moderation.mjs   (dev server on :5173)
// Also checks run-to-run determinism within each engine (same page, same file
// twice) so engine drift can be told apart from plain nondeterminism.
import { launchAll, openApp, bytes, check, finish, step, note, DEMO, SAMPLE0, SAMPLE1, SAMPLE2 } from './_lib.mjs'
import { evaluate } from '../../score.js'

const engines = await launchAll()
const files = { sample0: SAMPLE0, sample1: SAMPLE1, sample2: SAMPLE2, demo2: DEMO(2), demo3: DEMO(3), demo4: DEMO(4) }
const got = {}
for (const e of engines) {
  await step(e.name, async () => {
    const page = await openApp(e.browser)
    await page.waitForFunction(() => window.__analyze, null, { timeout: 60000 })
    got[e.name] = {}
    for (const [label, f] of Object.entries(files)) {
      const run = () =>
        page.evaluate(
          async ([b64]) => {
            const arr = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
            const m = await window.__analyze(URL.createObjectURL(new Blob([arr], { type: 'image/jpeg' })), () => {})
            return m.mod
          },
          [bytes(f).toString('base64')],
        )
      const a = await run(),
        b = await run()
      got[e.name][label] = a
      check(a && b && Math.abs(a.sexy - b.sexy) < 1e-6 && Math.abs(a.explicit - b.explicit) < 1e-6, e.name + ': moderation is deterministic run to run for ' + label, { a, b })
      check(a !== null, e.name + ': moderation model loaded for ' + label)
    }
    await page.context().close()
  })
}
const names = Object.keys(got)
for (const label of Object.keys(files)) {
  const rows = names.map((n) => got[n][label])
  if (rows.some((r) => !r)) continue
  note(label + ' sexy: ' + names.map((n, i) => n + '=' + rows[i].sexy.toFixed(3)).join(' ') + ' explicit: ' + names.map((n, i) => n + '=' + rows[i].explicit.toFixed(4)).join(' '))
  const flag = rows.map((r) => r.sexy >= 0.8)
  check(new Set(flag).size === 1, 'the "revealing" review signal (sexy >= 0.8) is the same on every engine for ' + label, names.map((n, i) => n + '=' + rows[i].sexy.toFixed(3)))
  const sx = rows.map((r) => r.sexy)
  check(Math.max(...sx) - Math.min(...sx) < 0.1, 'sexy probability drift < 0.1 for ' + label, { drift: +(Math.max(...sx) - Math.min(...sx)).toFixed(3) })
}
void evaluate
for (const e of engines) await e.browser.close()
finish('cross-browser moderation')
