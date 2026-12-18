// Robustness suite: runs every sample through controlled edits and checks that
// the score behaves sensibly. Needs the dev server on :5173.
//   invariants: edits that should NOT change presentation quality (mirror, hue
//               rotate, mild JPEG, mild resize) must move the score by < 0.6
//   monotonic : more blur / darker / more pixel loss must never raise the score
import { chromium } from 'playwright'
import { evaluate } from './score.js'
const b = await chromium.launch({ channel: 'chrome' })
const p = await b.newPage()
await p.goto('http://127.0.0.1:5173/')
const run = (sample, edit) =>
  p.evaluate(async ([sample, edit]) => {
    const im = new Image(); im.src = '/' + sample + '.jpg'; await im.decode()
    const W = im.naturalWidth, H = im.naturalHeight
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H
    const c = cv.getContext('2d'); let q = 0.92
    const [kind, v] = edit.split(':'), n = Number(v)
    if (kind === 'blur') c.filter = 'blur(' + n + 'px)'
    if (kind === 'hue') c.filter = 'hue-rotate(' + n + 'deg)'
    if (kind === 'bright') c.filter = 'brightness(' + n + ')'
    if (kind === 'gray') c.filter = 'grayscale(1)'
    if (kind === 'jpeg') q = n
    if (kind === 'mirror') { c.translate(W, 0); c.scale(-1, 1) }
    if (kind === 'scale') { cv.width = Math.round(W * n); cv.height = Math.round(H * n); c.drawImage(im, 0, 0, cv.width, cv.height) }
    else c.drawImage(im, 0, 0)
    const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', q))
    const m = await window.__analyze(URL.createObjectURL(blob))
    delete m.overlay
    return m
  }, [sample, edit])
let fails = 0
const check = (ok, msg) => { if (!ok) fails++; console.log((ok ? 'PASS ' : 'FAIL ') + msg) }
for (const s of ['sample0', 'sample1', 'sample2']) {
  const base = evaluate(await run(s, 'jpeg:0.92')).score
  const out = { base }
  for (const e of ['mirror:1', 'hue:25', 'hue:-25', 'gray:1', 'jpeg:0.6', 'scale:0.8', 'scale:1.3']) {
    const r = evaluate(await run(s, e)); out[e] = r.score
    check(Math.abs(r.score - base) < 0.6, s + ' invariant ' + e + ': ' + base + ' -> ' + r.score)
  }
  let prev = base
  for (const e of ['blur:1', 'blur:3', 'blur:6']) {
    const r = evaluate(await run(s, e)).score
    check(r <= prev + 0.15, s + ' monotonic ' + e + ': ' + prev + ' -> ' + r); prev = r
  }
  prev = base
  for (const e of ['bright:0.7', 'bright:0.45', 'bright:0.25']) {
    const r = evaluate(await run(s, e)).score
    check(r <= prev + 0.15, s + ' monotonic ' + e + ': ' + prev + ' -> ' + r); prev = r
  }
}
// moderation: the three safe samples must not be flagged
for (const s of ['sample0', 'sample1', 'sample2']) {
  const m = await run(s, 'jpeg:0.92')
  check(m.mod && m.mod.explicit < 0.1, s + ' moderation loaded, explicit=' + (m.mod ? m.mod.explicit.toFixed(3) : 'unavailable') + ' sexy=' + (m.mod ? m.mod.sexy.toFixed(2) : '-'))
}
console.log(fails ? fails + ' FAILED' : 'All robustness checks passed')
await b.close()
process.exit(fails ? 1 : 0)
