// Deterministic checks of the live matcher paths, in real Chrome against the
// running dev server (window.__prints / __analyze / __inspect / __identity).
//   node tests/identity/checks.mjs        exits 1 if any check fails
// A FAIL here is a real defect in the app (the check states the expected
// behaviour), not a flaky test. Artifacts stay in os.tmpdir().
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { open, dist, ROOT, MATCH, MISMATCH, SOURCES } from './harness.mjs'
import { evaluate } from '../../score.js'
import { CAM_GOOD, CAM_POOR, CAM_EDGE, CAM_BORDER } from './specs.mjs'

let fails = 0, passes = 0
const check = (ok, msg) => {
  ok ? passes++ : fails++
  console.log((ok ? 'PASS ' : 'FAIL ') + msg)
}
const maxAbs = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])))
const f3 = (x) => (typeof x === 'number' ? x.toFixed(3) : String(x))

const h = await open()
const g0 = await h.geom('s0'), g1 = await h.geom('s1')
const P = {}
for (const k of ['s0', 's1']) P[k] = (await h.allPrints(k))[0]
const analyze = (k, ref, spec, g) =>
  h.page.evaluate(
    async ([k, ref, spec, g]) => {
      const url = spec ? (await window.__h.run(k, spec, 'blob', g)).url : window.__h.urls[k]
      const m = await window.__analyze(url, () => {}, ref)
      delete m.overlay
      return m
    },
    [k, ref, spec, g],
  )
const verdict = (m) => {
  const e = evaluate(m, {})
  return { role: e.role, score: e.score, ids: e.integrity.signals.map((s) => s.id) }
}

// ---------- 1. descriptors: shape and determinism ------------------------------
check(P.s0.length === 128 && P.s1.length === 128 && P.s0.every(Number.isFinite), 'descriptor: 128 finite numbers')
check(P.s0.every((v) => Math.abs(v * 1e4 - Math.round(v * 1e4)) < 1e-6), 'descriptor: rounded to 4 decimals (what is stored)')
{
  let worst = 0
  for (let i = 0; i < 5; i++)
    for (const k of ['s0', 's1']) worst = Math.max(worst, maxAbs((await h.allPrints(k))[0], P[k]))
  check(worst <= 1e-4 + 1e-9, 'determinism: same image 5x in one page, max component diff ' + worst.toExponential(2) + ' (<= 1e-4)')
}
{
  // the same canvas through the live-camera path, repeated
  const a = await h.render('s0', { crop: { k: 2.4 } }, 'inspect', g0)
  const b = await h.render('s0', { crop: { k: 2.4 } }, 'inspect', g0)
  check(a.print && b.print && maxAbs(a.print, b.print) <= 1e-4 + 1e-9, 'determinism: inspect() twice on the same frame')
}
{
  // a brand new browser session (cold models, new GL/wasm context)
  const h2 = await open()
  let worst = 0
  for (const k of ['s0', 's1']) worst = Math.max(worst, maxAbs((await h2.allPrints(k))[0], P[k]))
  await h2.close()
  check(worst <= 1e-3, 'determinism: fresh browser session gives the same descriptors, max diff ' + worst.toExponential(2))
}
{
  const fx = JSON.parse(readFileSync(join(ROOT, 'fixtures/selfie.json'), 'utf8')).descriptors[0]
  check(dist(fx, P.s0) < 0.01, 'fixture: fixtures/selfie.json still equals the current descriptor of sample0 (dist ' + f3(dist(fx, P.s0)) + ')')
}
check((await h.page.evaluate(() => typeof window.__identity.closest)) === 'function', 'api: window.__identity exposes closest')

// ---------- 2. genuine vs impostor on clean photos -----------------------------
check(dist(P.s0, P.s1) <= MATCH, 'genuine: sample0 vs sample1 (same woman) is a clean match: ' + f3(dist(P.s0, P.s1)))
const strangers = []
for (const k of ['d1', 'd2', 'd3', 'd4', 'd5', 'd6']) {
  const bx = await h.boxes(k, 640)
  for (const b of bx) {
    const r = await h.render(k, { crop: { k: 2.4 } }, 'prints', { fw: b.fw, cx: b.cx, cy: b.cy })
    if (r.n === 1) strangers.push({ id: k + '@' + Math.round(b.cx), print: r.print })
  }
}
check(strangers.length >= 18, 'population: ' + strangers.length + ' stranger faces available')
{
  const ds = strangers.flatMap((s) => [dist(s.print, P.s0), dist(s.print, P.s1)])
  check(Math.min(...ds) > MISMATCH, 'impostors: every stranger face is BLOCKED (> ' + MISMATCH + ') against the woman, closest ' + f3(Math.min(...ds)))
  const nearest = strangers.map((s) => ({ id: s.id, d: Math.min(dist(s.print, P.s0), dist(s.print, P.s1)) })).sort((a, b) => a.d - b.d)[0]
  console.log('INFO nearest stranger ' + nearest.id + ' = ' + f3(nearest.d))
}

// ---------- 3. mirror invariance ----------------------------------------------
{
  const m0 = await h.render('s0', { crop: { k: 2.4 }, mirror: true }, 'prints', g0)
  const m1 = await h.render('s1', { crop: { k: 2.4 }, mirror: true }, 'prints', g1)
  check(dist(m0.print, P.s0) <= MATCH, 'mirror: mirrored sample0 still matches sample0: ' + f3(dist(m0.print, P.s0)))
  check(dist(m0.print, P.s1) <= MATCH && dist(m1.print, P.s0) <= MATCH, 'mirror: mirrored photos still match the other photo: ' + f3(dist(m0.print, P.s1)) + ', ' + f3(dist(m1.print, P.s0)))
  const ms = await h.render('d2', { crop: { k: 2.4 }, mirror: true }, 'prints', await h.geom('d2'))
  check(ms.n === 1 && Math.min(dist(ms.print, P.s0), dist(ms.print, P.s1)) > MISMATCH, 'mirror: a mirrored stranger is still blocked')
}

// ---------- 4. small faces and the 60 px floor ---------------------------------
for (const fw of [20, 40, 59]) {
  const r = await h.render('s0', { crop: { k: 2.4 }, faceW: fw }, 'prints', g0)
  check(r.n === 0 && r.print === null, 'prints(): a ' + fw + ' px face gives no print (floor is 60 px), got n=' + r.n)
}
for (const fw of [60, 64, 90]) {
  const r = await h.render('s0', { crop: { k: 2.4 }, faceW: fw }, 'prints', g0)
  check(r.n === 1 && dist(r.print, P.s0) <= MATCH, 'prints(): a ' + fw + ' px face still matches (' + (r.print ? f3(dist(r.print, P.s0)) : 'no print') + ')')
}
// A clear, frontal, real face a few px under the floor is "too small to compare"
// (identity-unchecked, review), never "cannot be read as a human face" (blocked).
for (const fw of [50, 52, 55, 57, 59]) {
  const m = await analyze('s0', [P.s0], { crop: { k: 2.4 }, faceW: fw }, g0)
  const v = verdict(m)
  check(
    m.source !== 'landmarker' || m.identity.unreadable === false,
    'small real face (' + fw + ' px): the mesh model READ it, so it must not be "unreadable (idol/statue)": identity=' + JSON.stringify(m.identity) + ' -> ' + v.role + ' [' + v.ids + ']',
  )
}

// ---------- 5. analyze(): consistency, unchecked and unreadable paths ----------
{
  const m = await analyze('s1', [P.s0])
  check(Math.abs(m.identity.distance - dist(P.s1, P.s0)) < 0.03, 'analyze vs prints: same distance for the same pair (' + f3(m.identity.distance) + ' vs ' + f3(dist(P.s1, P.s0)) + ')')
  const v = verdict(m)
  check(v.ids.every((i) => !i.startsWith('identity')) && v.role !== 'skip', 'analyze: her other photo raises no identity signal [' + v.ids + '] ' + v.role)
}
{
  const m = await analyze('d2', [P.s0, P.s1])
  const v = verdict(m)
  check(m.identity.distance > MISMATCH && v.ids.includes('identity') && v.role === 'skip' && v.score <= 3, 'analyze: a stranger photo is blocked, red, score ' + v.score + ' [' + v.ids + ']')
}
{
  const m = await analyze('s2', [P.s0])
  const v = verdict(m)
  check(m.identity.distance === null && m.identity.unreadable === false && v.ids.includes('identity-unchecked') && v.role !== 'main', 'full-body photo (face < 60 px): held back as identity-unchecked, not blocked: ' + JSON.stringify(m.identity) + ' [' + v.ids + '] ' + v.role)
}
{
  const m = await analyze('d5', [P.s0])
  const v = verdict(m)
  check(m.source === 'blaze-only' && m.identity.unreadable === true && m.identity.distance === null, 'blaze-only face (five-person demo photo): identity unreadable, distance null: source ' + m.source + ' ' + JSON.stringify(m.identity))
  check(v.ids.includes('identity-unreadable') && v.role === 'skip' && v.score <= 3, 'blaze-only face: blocked red [' + v.ids + '] ' + v.score)
}
{
  // photo with the user AND a stranger side by side: closest() picks the user's face
  const url = await h.page.evaluate(async ([g0, gs]) => {
    const a = (await window.__h.run('s0', { crop: { k: 2.4 } }, 'blob', g0)).url
    const b = (await window.__h.run('d2', { crop: { k: 2.4 } }, 'blob', gs)).url
    const load = (u) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = u })
    const [ia, ib] = await Promise.all([load(a), load(b)])
    const cv = document.createElement('canvas')
    cv.width = ia.width + ib.width + 40; cv.height = Math.max(ia.height, ib.height)
    const c = cv.getContext('2d'); c.fillStyle = '#808080'; c.fillRect(0, 0, cv.width, cv.height)
    c.drawImage(ib, 0, 0); c.drawImage(ia, ib.width + 40, 0)
    return URL.createObjectURL(await new Promise((r) => cv.toBlob(r, 'image/png')))
  }, [g0, await h.geom('d2')])
  const m = await h.page.evaluate(async ([u, ref]) => { const m = await window.__analyze(u, () => {}, ref); delete m.overlay; return m }, [url, [P.s0]])
  console.log('INFO user + stranger side by side: count ' + m.count + ' faces compared ' + m.identity.faces + ' distance ' + f3(m.identity.distance) + ' [' + verdict(m).ids + ']')
  check(m.identity.faces === 2 && m.identity.distance < MATCH, 'two-face photo: both faces are compared and the best one decides')
}

// ---------- 6. malformed stored reference must not switch the check off --------
for (const [label, ref] of [
  ['empty descriptor [[]]', [[]]],
  ['3-number descriptor', [[0.1, 0.2, 0.3]]],
  ['descriptor containing NaN', [P.s0.map((v, i) => (i === 7 ? NaN : v))]],
  ['descriptor of strings', [P.s0.map(String)]],
]) {
  let m, err
  try {
    m = await analyze('d2', ref) // a STRANGER's photo checked against a broken reference
  } catch (e) {
    err = e.message
  }
  if (err) {
    check(true, 'malformed reference (' + label + '): analyze refuses with an error (' + err.slice(0, 60) + ')')
    continue
  }
  const v = verdict(m)
  check(
    v.role === 'skip' || v.ids.some((i) => i.startsWith('identity')),
    'malformed reference (' + label + '): a stranger photo must not pass silently. distance=' + m.identity.distance + ' -> ' + v.role + ' score ' + v.score + ' [' + v.ids + ']',
  )
}

// ---------- 7. degenerate pictures ---------------------------------------------
for (const [label, w, hh] of [['1x1', 1, 1], ['8x8', 8, 8], ['2000x6 strip', 2000, 6], ['64x64 blank', 64, 64]]) {
  const r = await h.page.evaluate(async ([w, hh, ref]) => {
    const cv = document.createElement('canvas'); cv.width = w; cv.height = hh
    const c = cv.getContext('2d'); c.fillStyle = '#c08060'; c.fillRect(0, 0, w, hh)
    const u = URL.createObjectURL(await new Promise((r) => cv.toBlob(r, 'image/png')))
    try { const m = await window.__analyze(u, () => {}, ref); return { id: m.identity, count: m.count } } catch (e) { return { err: e.name + ': ' + e.message } }
  }, [w, hh, [P.s0]])
  check(!r.err || /^Error: (Could not|Please)/.test(r.err), 'degenerate ' + label + ': ' + JSON.stringify(r))
}

// ---------- 8. rotation: a real photo of the user, turned -----------------------
for (const rot of [90, 270, 300]) {
  const r = await h.render('s0', { crop: { k: 2.4 }, rot }, 'prints', g0)
  check(r.n === 1 && dist(r.print, P.s0) <= MATCH, 'rotated ' + rot + ' deg still matches: ' + (r.print ? f3(dist(r.print, P.s0)) : 'no print'))
}
for (const rot of [150, 180, 210]) {
  const r = await h.render('s0', { crop: { k: 2.4 }, rot }, 'prints', g0)
  check(r.n === 0 || dist(r.print, P.s0) <= MISMATCH, 'upside-down-ish (' + rot + ' deg) face of the user must not read as a different person: ' + (r.print ? f3(dist(r.print, P.s0)) : 'no print'))
}

// ---------- 9. the enrolment the live gate accepts ---------------------------------
// enroll.jsx accepts a front/back frame only with one face, size >= 0.28, mean luminance
// 70..200, a sharp-enough and not grainy face (checked in tests/enroll: liveness-hints,
// soft.mjs), and front/back distance <= 0.40. The poor/edge webcams of the report (lum ~50,
// noise 14) must be refused; the worst enrolment still accepted (CAM_BORDER) must keep
// strangers out and her own photos matching.
{
  const enrol = async (k, g, mk) => [await h.render(k, mk(1), 'inspect', g), await h.render(k, mk(2), 'inspect', g)]
  const gate = (fr) => fr.every((r) => r.count === 1 && r.print && r.size >= 0.28 && r.light >= 70 && r.light <= 200) && dist(fr[0].print, fr[1].print) <= 0.4
  const poor = await enrol('s0', g0, CAM_POOR)
  const edge0 = await enrol('s0', g0, CAM_EDGE)
  const edge1 = await enrol('s1', g1, CAM_EDGE)
  check(!gate(poor) && !gate(edge0) && !gate(edge1), 'the dim/noisy enrolments are now REFUSED by the live gate (lum ' + Math.round(poor[0].light) + ', ' + Math.round(edge0[0].light) + ', ' + Math.round(edge1[0].light) + ' < 70)')
  const bord0 = await enrol('s0', g0, CAM_BORDER)
  const bord1 = await enrol('s1', g1, CAM_BORDER)
  check(gate(bord0) && gate(bord1), 'precondition: the border enrolment IS accepted by the live gate (lum ' + Math.round(bord0[0].light) + ', ' + Math.round(bord1[0].light) + ', size ' + f3(bord0[0].size) + ')')
  const closestTo = (p, fr) => Math.min(...fr.map((r) => dist(p, r.print)))
  const night = { crop: { k: 2.4 }, bright: 0.3, noise: 14, faceW: 140, jpeg: 0.5 } // dark, noisy, small, recompressed photo of a STRANGER
  const d2 = (await h.boxes('d2', 640))[0]
  const np = await h.render('d2', night, 'prints', { fw: d2.fw, cx: d2.cx, cy: d2.cy })
  check(np.n === 1 && closestTo(np.print, bord0) >= MATCH, 'FALSE ACCEPT: a stranger\'s dark noisy photo must not be a clean match (<= ' + MATCH + ') for the woman\'s gate-accepted enrolment: distance ' + f3(closestTo(np.print, bord0)))
  const own1 = closestTo(P.s1, bord0), own0 = closestTo(P.s0, bord1)
  check(own1 <= MATCH && own0 <= MATCH, 'her own clean second photo must be a clean match for a gate-accepted enrolment: ' + f3(own1) + ' and ' + f3(own0))
  // same photo pair, good enrolment: the margin that quality removes
  const good = await enrol('s0', g0, CAM_GOOD)
  check(closestTo(P.s1, good) <= MATCH - 0.1, 'control: with a good enrolment her other photo matches with a wide margin: ' + f3(closestTo(P.s1, good)))
}
await h.close()
console.log(fails ? '\n' + fails + ' FAILED, ' + passes + ' passed' : '\nAll ' + passes + ' identity checks passed')
process.exit(fails ? 1 : 0)

