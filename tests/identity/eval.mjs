// Quantitative evaluation of the face matcher (identity.js descriptors + the
// MATCH 0.45 / MISMATCH 0.55 policy in score.js), in real Chrome against the
// running dev server. Reproduce:
//     node tests/identity/eval.mjs            (about 10-15 min the first time)
//     node tests/identity/eval.mjs --fresh    (ignore the cache in %TEMP%)
// Output: tests/identity/REPORT.md (tables) + %TEMP%/datepe-identity-eval/results.json
import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { open, dist, MATCH, MISMATCH, TMP, cached, saveCache, clearCache } from './harness.mjs'
import { SPECS, CAM_GOOD, CAM_TYPICAL, CAM_POOR, CAM_EDGE } from './specs.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
if (process.argv.includes('--fresh')) clearCache()
const t0 = Date.now()
const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(0).padStart(5) + 's', ...a)

// ---------- stats ----------
const q = (arr, p) => {
  if (!arr.length) return NaN
  const s = [...arr].sort((a, b) => a - b)
  const i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i)
  return s[lo] + (s[hi] - s[lo]) * (i - lo)
}
const summ = (arr) => ({ n: arr.length, min: q(arr, 0), p5: q(arr, 0.05), median: q(arr, 0.5), p95: q(arr, 0.95), max: q(arr, 1) })
const f2 = (x) => (Number.isFinite(x) ? x.toFixed(3) : '-')
const pct = (x) => (100 * x).toFixed(1) + '%'
const far = (imp, t) => imp.filter((d) => d <= t).length / imp.length // impostor accepted
const frr = (gen, t) => gen.filter((d) => d > t).length / gen.length // genuine refused
function eer(gen, imp) {
  let best = { t: 0, gap: 9, rate: 0 }
  for (let t = 0; t <= 1.2; t += 0.001) {
    const a = far(imp, t), r = frr(gen, t), gap = Math.abs(a - r)
    if (gap < best.gap) best = { t, gap, rate: (a + r) / 2, far: a, frr: r }
  }
  return best
}

// ---------- reference prints ----------
const h = await open()
const geom = { s0: await h.geom('s0'), s1: await h.geom('s1') }
const BASE = { crop: { k: 2.4 } }
const merge = (spec) => ({ ...BASE, ...spec })
const key = (k, spec, via, g) => k + '|' + via + '|' + JSON.stringify(spec) + '|' + Math.round(g.cx) + ',' + Math.round(g.cy) + ',' + Math.round(g.fw) + (via === 'inspect' ? '|v2' : '')
async function R(k, spec, via, g) {
  const full = merge(spec)
  const r = await cached(key(k, full, via, g), async () => {
    const o = await h.render(k, full, via, g)
    return { w: o.w, h: o.h, n: via === 'inspect' ? o.count : o.n, print: o.print, light: o.light, size: o.size, bytes: o.bytes }
  })()
  return r
}

// strangers: every face the windowed detector finds in the six face-api demo photos
const strangers = []
for (const k of ['d1', 'd2', 'd3', 'd4', 'd5', 'd6']) {
  const boxes = await cached('boxes|' + k, () => h.boxes(k, 640))()
  boxes.forEach((b, i) => strangers.push({ id: k + '.' + i, src: k, g: { count: 1, W: 0, H: 0, fw: b.fw, cx: b.cx, cy: b.cy } }))
}
log('stranger faces located:', strangers.length)
for (const s of strangers) {
  const c = await R(s.src, {}, 'prints', s.g)
  s.clean = c.n === 1 ? c.print : null
}
const usable = strangers.filter((s) => s.clean)
log('strangers with exactly one clean print:', usable.length, '/', strangers.length)

const refs = {}
for (const k of ['s0', 's1']) {
  const g = geom[k]
  const full = (await cached('full|' + k, () => h.allPrints(k))())
  const camRef = async (mk) => [await R(k, mk(1), 'inspect', g), await R(k, mk(2), 'inspect', g)]
  const good = await camRef(CAM_GOOD), typ = await camRef(CAM_TYPICAL), poor = await camRef(CAM_POOR), edge = await camRef(CAM_EDGE)
  refs[k] = {
    clean: [full[0]],
    camGood: good.map((r) => r.print),
    camTypical: typ.map((r) => r.print),
    camPoor: poor.map((r) => r.print),
    camEdge: edge.map((r) => r.print),
    light: { good: good[0].light, typ: typ[0].light, poor: poor[0].light, edge: edge[0].light },
  }
  for (const [n, rr] of [['camGood', good], ['camTypical', typ], ['camPoor', poor], ['camEdge', edge]])
    if (rr.some((r) => r.n !== 1 || !r.print)) log('WARNING: reference ' + k + ' ' + n + ' failed to enrol (count ' + rr.map((r) => r.n) + ')')
}
const REF_TYPES = ['clean', 'camGood', 'camTypical', 'camPoor', 'camEdge']
const closestOf = (probe, set) => Math.min(...set.map((r) => dist(probe, r)))
const enrolSelf = Object.fromEntries(['s0', 's1'].map((k) => [k, ['camGood', 'camTypical', 'camPoor', 'camEdge'].map((t) => dist(refs[k][t][0], refs[k][t][1]))]))
log('front/back enrolment distance (gate is 0.45) s0/s1 good,typical,poor:', JSON.stringify(enrolSelf))
log('enrolment frame mean luminance (gate rejects <45 or >225):', JSON.stringify({ s0: refs.s0.light, s1: refs.s1.light }))

// ---------- main sweep ----------
const rows = [] // {spec id, group, label, stress, kind:'gen'|'imp', who, ref, d}
const dropped = []
const womanProbe = {}
let done = 0
for (const sp of SPECS) {
  // genuine: probe = degraded photo y, reference built from the OTHER photo x (cross-photo)
  // and from the same photo y (same-photo: isolates degradation from pose/scene change)
  for (const y of ['s0', 's1']) {
    const x = y === 's0' ? 's1' : 's0'
    const p = await R(y, sp.spec, 'prints', geom[y])
    if (p.n !== 1 || !p.print) {
      dropped.push({ spec: sp.id, who: y, n: p.n })
      for (const t of REF_TYPES) rows.push({ ...meta(sp), kind: 'gen', who: y, ref: t, d: null, noPrint: p.n })
      continue
    }
    womanProbe[y + '|' + sp.id] = p.print
    for (const t of REF_TYPES) {
      rows.push({ ...meta(sp), kind: 'gen', who: y, ref: t, d: closestOf(p.print, refs[x][t]) })
      rows.push({ ...meta(sp), kind: 'gen-same', who: y, ref: t, d: closestOf(p.print, refs[y][t]) })
    }
  }
  // impostors: each stranger face, same degradation, against both of the woman's reference sets
  for (const s of usable) {
    const p = await R(s.src, sp.spec, 'prints', s.g)
    if (p.n !== 1 || !p.print) {
      dropped.push({ spec: sp.id, who: s.id, n: p.n })
      continue
    }
    s.byspec ??= {}
    s.byspec[sp.id] = p.print
    for (const x of ['s0', 's1'])
      for (const t of REF_TYPES) rows.push({ ...meta(sp), kind: 'imp', who: s.id, ref: t, refPhoto: x, d: closestOf(p.print, refs[x][t]) })
  }
  done++
  if (done % 10 === 0) { saveCache(); log('specs done', done + '/' + SPECS.length) }
}
function meta(sp) { return { spec: sp.id, group: sp.group, label: sp.label, stress: sp.stress } }
saveCache()

// stranger vs stranger (strangers degraded vs clean strangers; pairs under 0.5 clean are unlabelled)
const ssPairs = []
const unlabelled = []
for (let i = 0; i < usable.length; i++)
  for (let j = 0; j < usable.length; j++) {
    if (i === j) continue
    const dc = dist(usable[i].clean, usable[j].clean)
    if (dc < 0.5 && usable[i].src !== usable[j].src) { if (i < j) unlabelled.push({ a: usable[i].id, b: usable[j].id, d: dc }); continue }
    ssPairs.push({ clean: true, d: dc, a: usable[i].id, b: usable[j].id })
    for (const id of ['control:plain crop (PNG)']) void id
    for (const sp of SPECS.filter((x) => !x.stress && usable[j].byspec?.[x.id]))
      ssPairs.push({ clean: false, spec: sp.id, d: dist(usable[j].byspec[sp.id], usable[i].clean), a: usable[i].id, b: usable[j].id })
  }
// Two faces in the SAME photo are different people by construction, so same-photo pairs are always labelled impostors.
// (i, j) pair uses j degraded as probe and i clean as the reference

// ---------- tables ----------
const gen = (f) => rows.filter((r) => r.kind === 'gen' && r.d != null && f(r)).map((r) => r.d)
const imp = (f) => rows.filter((r) => r.kind === 'imp' && f(r)).map((r) => r.d)
const out = []
const P = (s = '') => out.push(s)
const row = (cells) => '| ' + cells.join(' | ') + ' |'
const tbl = (head, rowsArr) => { P(row(head)); P(row(head.map(() => '---'))); rowsArr.forEach((r) => P(row(r))); P() }

const camTypical = ['camTypical', 'camPoor', 'camGood', 'camEdge']
const populations = [
  ['Genuine, realistic degradations, clean reference', gen((r) => !r.stress && r.ref === 'clean')],
  ['Genuine, realistic degradations, webcam reference (good+typical+poor+edge)', gen((r) => !r.stress && camTypical.includes(r.ref))],
  ['Genuine, realistic degradations, ALL references', gen((r) => !r.stress)],
  ['Genuine, incl. stress levels, ALL references', gen(() => true)],
  ['Impostor (strangers), same degradations, clean reference', imp((r) => !r.stress && r.ref === 'clean')],
  ['Impostor (strangers), realistic, webcam reference', imp((r) => !r.stress && camTypical.includes(r.ref))],
  ['Impostor (strangers), realistic, ALL references', imp((r) => !r.stress)],
  ['Impostor (strangers), incl. stress levels, ALL references', imp(() => true)],
  ['Impostor, stranger vs stranger, clean pairs (labelled only)', ssPairs.filter((x) => x.clean).map((x) => x.d)],
  ['Impostor, stranger vs stranger, degraded probe (labelled only)', ssPairs.filter((x) => !x.clean).map((x) => x.d)],
]
const GEN_REAL_ALL = gen((r) => !r.stress), IMP_REAL_ALL = imp((r) => !r.stress)
const GEN_ALL = gen(() => true), IMP_ALL = imp(() => true)

P('# Face matcher evaluation (generated)')
P()
P('Generated by `node tests/identity/eval.mjs` on ' + new Date().toISOString().slice(0, 10) + '. Descriptor model: face-api ResNet via `identity.js` (`prints()` for photo uploads, `inspect(...,true)` for webcam enrolment). Policy: MATCH <= ' + MATCH + ', MISMATCH > ' + MISMATCH + ' (`score.js` IDENTITY).')
P()
const notes = join(HERE, 'report-notes.md')
if (existsSync(notes)) { P(readFileSync(notes, 'utf8')); P() }

P('## 1. Population')
P()
P('- Woman: `public/sample0.jpg` (frontal, smiling, face ' + Math.round(geom.s0.fw) + ' px) and `public/sample1.jpg` (3/4 turn, face ' + Math.round(geom.s1.fw) + ' px). Clean cross-photo distance: **' + f2(dist(refs.s0.clean[0], refs.s1.clean[0])) + '**.')
P('- Strangers: ' + usable.length + ' faces located by a sliding-window detector in the six `@vladmandic/face-api/demo` photos (' + strangers.length + ' located, ' + (strangers.length - usable.length) + ' dropped for not giving exactly one print). ' + unlabelled.length + ' stranger pairs closer than 0.5 are treated as possibly the same person and left unlabelled: ' + (unlabelled.map((u) => u.a + '~' + u.b + ' (' + f2(u.d) + ')').join(', ') || 'none') + '.')
P('- Reference sets: `clean` (the other sample photo), and webcam-simulated enrolment (two frames each, via the live `inspect()` path): `camGood` (220 px face, noise 4), `camTypical` (200 px, noise 8, x0.7, blur 0.7), `camPoor` (150 px, noise 14, x0.45, blur 1.2). Front/back self-distance of each enrolment (gate 0.45), s0 / s1: `' + JSON.stringify(enrolSelf) + '`.')
P('- ' + SPECS.length + ' degradation settings (' + SPECS.filter((s) => s.stress).length + ' flagged stress) x 2 woman photos x 4 reference sets (genuine) and x ' + usable.length + ' strangers x 2 photos x 4 reference sets (impostor). Dropped (no single print after degradation): ' + dropped.length + '.')
P()
P('## 2. Distance distributions')
P()
tbl(['Population', 'n', 'min', 'p5', 'median', 'p95', 'max'], populations.map(([n, a]) => { const s = summ(a); return [n, s.n, f2(s.min), f2(s.p5), f2(s.median), f2(s.p95), f2(s.max)] }))

P('## 3. Error rates at the shipped thresholds')
P()
P('FAR = impostor distance <= t (would be accepted). FRR = genuine distance > t. At 0.45 FRR means "not a clean match" (weak or blocked), at 0.55 it means "blocked as not you".')
P()
const rate = (g, i, name) => [name, g.length, i.length, pct(far(i, MATCH)), pct(far(i, MISMATCH)), pct(frr(g, MATCH)), pct(frr(g, MISMATCH)), (() => { const e = eer(g, i); return f2(e.t) + ' (' + pct(e.rate) + ')' })()]
tbl(['Set', 'genuine n', 'impostor n', 'FAR @0.45 (clean accept)', 'FAR @0.55 (not blocked)', 'FRR @0.45', 'FRR @0.55 (false block)', 'EER threshold (rate)'], [
  rate(GEN_REAL_ALL, IMP_REAL_ALL, 'realistic degradations, all refs'),
  rate(GEN_ALL, IMP_ALL, 'incl. stress, all refs'),
  rate(gen((r) => !r.stress && r.ref === 'clean'), imp((r) => !r.stress && r.ref === 'clean'), 'realistic, clean ref'),
  rate(gen((r) => !r.stress && camTypical.includes(r.ref)), imp((r) => !r.stress && camTypical.includes(r.ref)), 'realistic, webcam refs'),
  rate(gen((r) => r.ref === 'camPoor'), imp((r) => r.ref === 'camPoor'), 'incl. stress, poor webcam ref'),
])
const lowestImp = rows.filter((r) => r.kind === 'imp').sort((a, b) => a.d - b.d).slice(0, 8)
P('Lowest 8 impostor distances (any degradation, any reference): ' + lowestImp.map((r) => f2(r.d) + ' (' + r.who + ' vs ' + r.refPhoto + '/' + r.ref + ', ' + r.spec + ')').join('; ') + '.')
P()
const closePairs = ssPairs.filter((x) => x.clean).sort((a, b) => a.d - b.d).filter((x, k, arr) => k % 2 === 0).slice(0, 4)
const ssDeg = ssPairs.filter((x) => !x.clean)
P('Stranger-vs-stranger with the probe degraded (realistic settings): ' + ssDeg.filter((x) => x.d <= MATCH).length + ' of ' + ssDeg.length + ' ordered pairs <= 0.45' + (ssDeg.some((x) => x.d <= MATCH) ? ' (' + ssDeg.filter((x) => x.d <= MATCH).slice(0, 6).map((x) => 'ref ' + x.a + ' vs probe ' + x.b + ' @ ' + x.spec + ' = ' + f2(x.d)).join('; ') + ')' : '') + '; ' + ssDeg.filter((x) => x.d <= MISMATCH).length + ' <= 0.55 (' + pct(ssDeg.filter((x) => x.d <= MISMATCH).length / ssDeg.length) + '). These are two DIFFERENT people (the closest thing to look-alikes in this data), so any hit here is a genuine false accept.')
P()
P('Closest CLEAN pairs of two different people (stranger vs stranger, no degradation, same-photo pairs included as certain impostors): ' + closePairs.map((x) => x.a + ' / ' + x.b + ' = ' + f2(x.d)).join('; ') + '. (Ordered pairs are symmetric, so each appears once.)')
P()
const impUnder = (t) => rows.filter((r) => r.kind === 'imp' && r.d <= t)
P('Impostor distances <= 0.45 (false accepts): **' + impUnder(MATCH).length + '**; between 0.45 and 0.55 (weak band): **' + (impUnder(MISMATCH).length - impUnder(MATCH).length) + '** of ' + rows.filter((r) => r.kind === 'imp').length + '.')
if (impUnder(MISMATCH).length)
  P('Impostor rows <= 0.55: ' + impUnder(MISMATCH).slice(0, 25).map((r) => r.who + '/' + r.refPhoto + '/' + r.ref + ' @ ' + r.spec + ' = ' + f2(r.d)).join('; '))
P()
// Group-photo and 2-reference effect on FAR: min over k independent impostor draws
function minOfK(pool, k, trials = 20000) {
  let seed = 7
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296)
  let c45 = 0, c55 = 0
  for (let i = 0; i < trials; i++) {
    let m = 9
    for (let j = 0; j < k; j++) m = Math.min(m, pool[Math.floor(rnd() * pool.length)])
    if (m <= MATCH) c45++
    if (m <= MISMATCH) c55++
  }
  return [pct(c45 / trials), pct(c55 / trials)]
}
const poolFar = IMP_REAL_ALL
P('Per-photo FAR when `closest()` takes the minimum over up to 4 faces x 2 stored selfies (bootstrap of the realistic impostor pool, ' + poolFar.length + ' draws; assumes independence, so it is only a rough extrapolation):')
P()
tbl(['faces compared per photo', 'FAR @0.45', 'FAR @0.55'], [1, 2, 4, 8].map((k) => [String(k), ...minOfK(poolFar, k)]))

P('### 3b. Threshold sweep (what each possible MATCH / MISMATCH value would do)')
P()
tbl(['threshold t', 'FAR realistic', 'FAR incl. stress', 'FAR vs poor/edge webcam ref only', 'FRR realistic (genuine > t)', 'FRR incl. stress'], [0.3, 0.35, 0.4, 0.42, 0.45, 0.48, 0.5, 0.52, 0.55, 0.58, 0.6, 0.65].map((t) => [
  String(t),
  pct(far(IMP_REAL_ALL, t)),
  pct(far(IMP_ALL, t)),
  pct(far(imp((r) => r.ref === 'camPoor' || r.ref === 'camEdge'), t)),
  pct(frr(GEN_REAL_ALL, t)),
  pct(frr(GEN_ALL, t)),
]))
P('### 3c. Impostor and genuine distance by REFERENCE quality (all degradations incl. stress)')
P()
tbl(['reference', 'impostor min', 'impostor p5', 'impostor median', 'impostor FAR @0.45', 'impostor FAR @0.55', 'genuine median', 'genuine p95', 'genuine max'], REF_TYPES.map((t) => {
  const i = imp((r) => r.ref === t), g = gen((r) => r.ref === t)
  return [t + (t === 'clean' ? '' : ' (mean lum ' + Math.round(refs.s0.light[{ camGood: 'good', camTypical: 'typ', camPoor: 'poor', camEdge: 'edge' }[t]]) + ')'), f2(q(i, 0)), f2(q(i, 0.05)), f2(q(i, 0.5)), pct(far(i, MATCH)), pct(far(i, MISMATCH)), f2(q(g, 0.5)), f2(q(g, 0.95)), f2(q(g, 1))]
}))

P('## 4. Effect of each degradation on the genuine distance')
P()
P('Cross-photo genuine distance (probe = degraded photo, reference = the OTHER sample photo). Cells show `clean-ref / typical-webcam-ref`; **bold** > 0.45 (no clean match), **bold + !** > 0.55 (falsely blocked); `-` = no usable print (face lost or < 60 px). Last column: lowest impostor distance (any stranger, any reference) under the same degradation. Stress rows are marked with *.')
P()
const groups = [...new Set(SPECS.map((s) => s.group))]
const cell = (d) => (d == null ? '-' : d > MISMATCH ? '**' + f2(d) + '!**' : d > MATCH ? '**' + f2(d) + '**' : f2(d))
for (const g of groups) {
  P('### ' + g)
  P()
  const trs = []
  for (const sp of SPECS.filter((s) => s.group === g)) {
    const get = (who, ref) => rows.find((r) => r.kind === 'gen' && r.spec === sp.id && r.who === who && r.ref === ref)?.d ?? null
    const impd = rows.filter((r) => r.kind === 'imp' && r.spec === sp.id).map((r) => r.d)
    const impTyp = rows.filter((r) => r.kind === 'imp' && r.spec === sp.id && r.ref === 'camTypical').map((r) => r.d)
    trs.push([
      sp.label + (sp.stress ? ' *' : ''),
      cell(get('s0', 'clean')) + ' / ' + cell(get('s0', 'camTypical')),
      cell(get('s1', 'clean')) + ' / ' + cell(get('s1', 'camTypical')),
      impd.length ? f2(Math.min(...impd)) : '-',
      impd.length ? f2(q(impd, 0.5)) : '-',
      impTyp.length ? f2(Math.min(...impTyp)) : '-',
    ])
  }
  tbl(['level', 'probe s0 (ref = s1)', 'probe s1 (ref = s0)', 'impostor min (all refs)', 'impostor median', 'impostor min (typical-webcam ref)'], trs)
}

P('## 5. Which degradations break genuine matching')
P()
const bad = (t) => {
  const m = {}
  for (const r of rows.filter((r) => r.kind === 'gen' && r.d != null && r.d > t)) {
    const k = r.spec + (r.stress ? ' *' : '')
    ;(m[k] ??= []).push(r.who + '/' + r.ref)
  }
  return m
}
const over55 = bad(MISMATCH), over45 = bad(MATCH)
P('Settings where at least one genuine pair is **blocked (> 0.55)**: ' + (Object.keys(over55).length ? '' : 'none'))
P()
for (const [k, v] of Object.entries(over55)) P('- ' + k + ': ' + v.length + ' of ' + 8 + ' genuine combos (' + v.slice(0, 8).join(', ') + ')')
P()
P('Settings where at least one genuine pair is only **weak (0.45 - 0.55)**: ' + Object.keys(over45).filter((k) => !over55[k]).length + ' settings (listed in section 4, bold cells).')
P()
if (dropped.length) {
  P('Settings where the degraded face was lost entirely (no print): ' + [...new Set(dropped.filter((d) => d.who === 's0' || d.who === 's1').map((d) => d.spec + ' [' + d.who + ']'))].join('; '))
  P()
}

P('## 6. Same-photo distance (degradation in isolation)')
P()
P('Distance between a degraded copy and the SAME clean photo (no pose or scene change).')
P()
const sameBy = (g) => rows.filter((r) => r.kind === 'gen-same' && r.d != null && r.group === g && r.ref === 'clean').map((r) => r.d)
tbl(['group', 'min', 'median', 'max'], groups.map((g) => { const a = sameBy(g); return [g, f2(Math.min(...a)), f2(q(a, 0.5)), f2(Math.max(...a))] }))

// ---------- 7. enrolment quality sweep ----------
P('## 7. How much the QUALITY of the live enrolment matters')
P()
P('The enrolment gate in `enroll.jsx` only requires: exactly one face, face width >= 0.22 of the frame, mean luminance 45..225 and a front/back self-distance <= 0.45. Here the enrolment frame is degraded step by step (everything else typical: 200 px face, noise 8, x0.7 brightness, blur 0.7 unless that axis is being swept), then the same four probe conditions are matched against it: the other clean photo, low light (x0.3 + noise 12), night shot (x.3, noise 14, 140 px, q50) and typical webcam. `gate` = would enroll.jsx accept this frame. Genuine = distance of the woman\'s probes to this enrolment (both photos); impostor = the ' + usable.length + ' strangers under the same four conditions against this enrolment (both photos).')
P()
const probeSpecs = ['control:plain crop (PNG)', 'light:low light (x0.3 + noise 12)', 'phone-share-like:night shot (x.3, noise 14, faceW 140, q50)', 'webcam-like probe:typical webcam (200px, noise 8, x.7, blur .7, q60)']
const baseCam = { faceW: 200, noise: 8, bright: 0.7, blur: 0.7 }
const sweeps = [
  ['brightness', 'bright', [1, 0.8, 0.6, 0.5, 0.45, 0.4, 0.35]],
  ['noise sigma', 'noise', [2, 4, 8, 14, 20, 30]],
  ['face width px', 'faceW', [260, 200, 170, 150, 142, 130, 110]],
  ['blur px', 'blur', [0, 0.7, 1.2, 2, 3, 4]],
]
const sweepRows = []
for (const [name, k, levels] of sweeps)
  for (const lv of levels) {
    const mk = (seed) => ({ crop: { k: 3.2, aspect: 0.75 }, ...baseCam, [k]: lv, seed })
    const enr = {}
    let ok = true
    for (const x of ['s0', 's1']) {
      const fr = [await R(x, mk(1), 'inspect', geom[x]), await R(x, mk(2), 'inspect', geom[x])]
      if (fr.some((r) => r.n !== 1 || !r.print)) { ok = false; break }
      enr[x] = { set: fr.map((r) => r.print), light: fr[0].light, size: fr[0].size, self: dist(fr[0].print, fr[1].print) }
    }
    if (!ok) { sweepRows.push([name, String(lv), 'no enrolment (face lost)', '-', '-', '-', '-', '-', '-']); continue }
    const gate = ['s0', 's1'].every((x) => enr[x].size >= 0.22 && enr[x].light >= 45 && enr[x].light <= 225 && enr[x].self <= 0.45)
    const gd = [], idd = []
    for (const y of ['s0', 's1']) {
      const x = y === 's0' ? 's1' : 's0'
      for (const ps of probeSpecs) { const pr = womanProbe[y + '|' + ps]; if (pr) gd.push(closestOf(pr, enr[x].set)) }
    }
    for (const x of ['s0', 's1'])
      for (const s of usable) for (const ps of probeSpecs) { const pr = s.byspec?.[ps]; if (pr) idd.push(closestOf(pr, enr[x].set)) }
    sweepRows.push([name, String(lv), gate ? 'yes' : 'NO (' + ['s0', 's1'].map((x) => 'lum ' + Math.round(enr[x].light) + ', size ' + enr[x].size.toFixed(2) + ', self ' + enr[x].self.toFixed(2)).join(' / ') + ')', f2(q(gd, 0.5)), f2(Math.max(...gd)), f2(Math.min(...idd)), pct(far(idd, MATCH)), pct(far(idd, MISMATCH)), pct(frr(gd, MATCH))])
  }
tbl(['axis', 'level', 'gate accepts?', 'genuine median', 'genuine max', 'impostor min', 'FAR @0.45', 'FAR @0.55', 'FRR @0.45 (genuine not a clean match)'], sweepRows)

writeFileSync(join(HERE, 'REPORT.md'), out.join('\n') + '\n')
writeFileSync(join(TMP, 'results.json'), JSON.stringify({ rows, dropped, unlabelled, enrolSelf, usable: usable.map((u) => u.id) }))
log('wrote tests/identity/REPORT.md')
await h.close()
