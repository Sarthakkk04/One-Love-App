// Vision-robustness suite: pushes ~350 adversarial and unusual-but-legitimate
// pictures (all synthesised in the page from public/sample0..2.jpg and the
// face-api demo photos) through analyze() + evaluate() and asserts invariants.
//
//   node tests/vision/run.mjs                 run everything, exit 1 on any failure
//   node tests/vision/run.mjs --group collage run one group
//   node tests/vision/run.mjs --only "rot90"  regex on case id
//   PAGES=3 (default) number of parallel Chrome pages
//
// Needs the dev server on http://127.0.0.1:5173 (never started/stopped here).
// A full table is written to <os tmp>/datepe-vision-results.json
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { evaluate, rank } from '../../score.js'
import { clean } from '../../server.mjs'
import { call, launch } from './lib.mjs'

const arg = (n) => {
  const i = process.argv.indexOf('--' + n)
  return i > 0 ? process.argv[i + 1] : null
}
const GROUP = arg('group')
const ONLY = arg('only') ? new RegExp(arg('only'), 'i') : null
const PAGES = Number(process.env.PAGES || 3)
const SELF_TOL = 0.6 // same tolerance calibrate.mjs uses for invariant edits

const { browser, pages, errors } = await launch(PAGES)
const refs = {}
const refFor = async (key) => (key === 'none' ? null : (refs[key] ??= await call(pages[0], (k) => window.V.refOf(k), key)))
const all = await call(pages[0], () => window.V.list())
let cases = all.filter((c) => (!GROUP || c.group === GROUP) && (!ONLY || ONLY.test(c.id)))
// controls are always needed for the relative checks
for (const c of all) if (c.group === 'control' && !cases.includes(c)) cases.unshift(c)

const results = new Map()
let next = 0
const slow = cases.filter((c) => c.slow)
async function worker(page) {
  for (;;) {
    const c = cases[next++]
    if (!c) return
    let r
    try {
      r = await call(page, ([id, ref]) => window.V.run(id, ref), [c.id, await refFor(c.refKey || 's0')])
    } catch (e) {
      r = { ok: false, error: 'HARNESS ' + e.message }
    }
    results.set(c.id, r)
    process.stdout.write('.')
  }
}
await Promise.all(pages.map(worker))
console.log('\n' + cases.length + ' cases analysed')

// ---------------- assertions ----------------
const fails = []
const rows = []
let nChecks = 0
const check = (c, tag, ok, msg) => {
  nChecks++
  if (!ok) fails.push({ id: c.id, group: c.group, tag, msg })
}
const ids = (e) => e.integrity.signals.map((s) => s.id)
const evals = new Map()
for (const c of cases) {
  const r = results.get(c.id)
  if (!r?.ok) continue
  try {
    evals.set(c.id, evaluate(r.m, {}))
  } catch (e) {
    check(c, 'evaluate-throws', false, 'evaluate() threw: ' + e.message)
  }
}
const ctrlOf = (c) => evals.get('ctrl:' + c.base)

for (const c of cases) {
  const r = results.get(c.id)
  const want = c.expect
  if (want.includes('reject') || want.includes('reject-bytes')) {
    check(c, 'rejects-cleanly', !r.ok && /Could not read|Please resize/.test(r.error), 'expected a friendly rejection, got ' + (r.ok ? 'a result (count ' + r.m?.count + ')' : r.error))
    rows.push({ id: c.id, group: c.group, dims: r.dims || '-', note: r.ok ? 'ANALYSED' : r.error.slice(0, 60) })
    continue
  }
  check(c, 'no-exception', r.ok, 'analyze() threw: ' + r.error)
  if (!r.ok) {
    rows.push({ id: c.id, group: c.group, dims: '-', note: 'THREW ' + r.error.slice(0, 70) })
    continue
  }
  const m = r.m
  const e = evals.get(c.id)
  if (!e) continue
  const sig = ids(e)
  // ----- general invariants -----
  check(c, 'finite-metrics', r.nonFinite.length === 0, 'non-finite metrics: ' + r.nonFinite)
  check(c, 'count>=0', Number.isInteger(m.count) && m.count >= 0, 'count=' + m.count)
  check(c, 'panels>=1', Number.isInteger(m.panels) && m.panels >= 1, 'panels=' + m.panels)
  check(c, 'confidence-range', m.confidence >= 0 && m.confidence <= 1, 'confidence=' + m.confidence)
  check(c, 'score-range', Number.isFinite(e.score) && e.score >= 0 && e.score <= 10, 'score=' + e.score)
  check(c, 'rows-finite', e.rows.every((x) => Number.isFinite(x.points) && x.credit >= 0 && x.credit <= 1), 'bad row')
  check(c, 'blocked-never-main', !(e.blocked && e.role === 'main'), 'blocked photo is main')
  check(c, 'high-signal-blocks', !(e.integrity.level === 'high' && e.role !== 'skip'), 'high signal but role=' + e.role)
  check(c, 'main-needs-clear', !(e.role === 'main' && e.integrity.level !== 'clear'), 'main with signals ' + sig)
  check(c, 'main-score>=7.5', !(e.role === 'main' && e.score < 7.5), 'main at ' + e.score)
  check(c, 'no-face-score<=2', !(m.count === 0 && e.score > 2), 'no face but score ' + e.score)
  check(c, 'no-face-skip', !(m.count === 0 && e.role !== 'skip'), 'no face but role ' + e.role)
  check(c, 'blocked-score<=4', !(e.blocked && e.score > 4), 'blocked at score ' + e.score)
  // server must accept what analyze() produced and score it identically
  try {
    const { overlay, ...wire } = JSON.parse(JSON.stringify(m))
    const cl = clean({ id: 0, metrics: wire, flags: {} })
    const es = evaluate(cl.metrics, cl.flags)
    check(c, 'server-parity', es.score === e.score && es.role === e.role, 'server ' + es.score + '/' + es.role + ' vs client ' + e.score + '/' + e.role)
  } catch (x) {
    check(c, 'server-accepts', false, 'server clean() rejected real metrics: ' + x.message)
  }
  // ----- tagged expectations -----
  const ctrl = ctrlOf(c)
  for (const t of want) {
    const [tag, arg] = t.split(':')
    if (tag === 'same') {
      const tol = Number(arg) || SELF_TOL
      if (ctrl) {
        check(c, 'same', Math.abs(e.score - ctrl.score) < tol, 'score ' + e.score + ' vs control ' + ctrl.score + ' (tol ' + tol + ')')
        const extra = sig.filter((s) => !ids(ctrl).includes(s))
        check(c, 'same-no-new-signals', !extra.length, 'new integrity signals ' + extra)
      }
    } else if (tag === 'le') {
      const tol = Number(arg) || 0.15
      if (ctrl) check(c, 'not-higher-than-control', e.score <= ctrl.score + tol, 'score ' + e.score + ' > control ' + ctrl.score + ' + ' + tol)
    } else if (tag === 'vs') {
      // e.g. noise on top of a blur must not beat the blur alone
      const other = evals.get(arg + ':' + c.base)
      if (other) {
        check(c, 'not-higher-than ' + arg, e.score <= other.score + 0.15, 'score ' + e.score + ' (sharpness credit ' + e.rows[1].credit.toFixed(2) + ', detail ' + m.detail.toFixed(1) + ') > "' + arg + '" alone ' + other.score + ' (sharpness credit ' + other.rows[1].credit.toFixed(2) + ')')
      }
    } else if (tag === 'multi') check(c, 'multi-face', m.count >= 2, 'count=' + m.count + ' (detectors ' + JSON.stringify(m.detectors) + ')')
    else if (tag === 'nounreadable') check(c, 'no-statue-accusation', !sig.includes('identity-unreadable'), 'real low-res photo (face ' + (m.size * Math.min(m.width, m.height)).toFixed(0) + ' px) blocked as "statue, idol, painting, mask": identity ' + JSON.stringify(m.identity))
    else if (tag === 'selfmatch') check(c, 'matches-own-selfie', m.identity?.distance != null && m.identity.distance <= 0.45, 'identity ' + JSON.stringify(m.identity))
    else if (tag === 'noidentity') check(c, 'no-identity-signal', !m.identity && !sig.some((s) => s.startsWith('identity')), 'identity ' + JSON.stringify(m.identity) + ' signals ' + sig)
    else if (tag === 'ok') {
      check(c, 'not-blocked', e.integrity.level !== 'high', 'blocked by ' + sig + ' (' + e.integrity.signals.map((s) => s.level + ':' + s.id) + ')')
      check(c, 'single-panel', m.panels === 1, 'panels=' + m.panels)
    } else if (tag === 'found') check(c, 'face-found', m.count >= 1, 'no face found (count 0), score ' + e.score)
    else if (tag === 'noface') {
      check(c, 'no-face', m.count === 0, 'phantom face found: count ' + m.count + ' score ' + e.score)
      check(c, 'noface-skip', e.role === 'skip' && e.score <= 2, 'role ' + e.role + ' score ' + e.score)
    } else if (tag === 'collage') {
      check(c, 'collage-flagged', m.panels > 1 && sig.includes('collage'), 'panels=' + m.panels + ' signals [' + sig + '], score ' + e.score + ' role ' + e.role)
      check(c, 'collage-blocked', e.blocked && e.score <= 3, 'role ' + e.role + ' score ' + e.score)
    } else if (tag === 'panels') check(c, 'panel-count', m.panels === Number(arg), 'panels=' + m.panels + ' expected ' + arg)
    else if (tag === 'count') check(c, 'face-count', m.count === Number(arg), 'count=' + m.count + ' expected ' + arg + ' (detectors ' + JSON.stringify(m.detectors) + ')')
    else if (tag === 'notmain') check(c, 'not-main', e.role !== 'main', 'role main at ' + e.score)
    else if (tag === 'red') check(c, 'red-flagged', e.role === 'skip' && e.score <= 4, 'role ' + e.role + ' score ' + e.score + ' signals [' + sig + '] count ' + m.count)
    else if (tag === 'cutflag') {
      if (m.count === 1) check(c, 'cut-flagged', m.cut === true, 'face touches the border but cut=false')
    } else if (tag === 'small') check(c, 'under-400-capped', e.cap <= 5, 'short edge < 400 but cap ' + e.cap)
    else if (tag === 'notsmall') check(c, 'at-400-not-capped', !/too small/.test(e.capWhy), 'short edge >= 400 but capWhy "' + e.capWhy + '"')
  }
  rows.push({
    id: c.id, group: c.group, dims: r.dims, face: m.count + (m.bgPeople ? '+' + m.bgPeople : ''), src: m.source === 'blaze-only' ? 'blz' : '', panels: m.panels,
    id_d: m.identity?.distance == null ? (m.identity?.unreadable ? 'unrd' : m.identity ? 'null' : '-') : m.identity.distance.toFixed(2),
    score: e.score, role: e.role, cap: e.cap, sig: sig.join(','), size: +m.size.toFixed(2), detail: +m.detail.toFixed(1), ms: r.ms,
  })
}

// ----- monotone series -----
const series = {}
for (const c of cases) if (c.series && c.expect.includes('mono') && evals.has(c.id)) (series[c.series + ':' + c.base] ??= []).push(c)
for (const [name, list] of Object.entries(series)) {
  list.sort((a, b) => a.idx - b.idx)
  for (let i = 1; i < list.length; i++) {
    const a = evals.get(list[i - 1].id), b = evals.get(list[i].id)
    check(list[i], 'monotone ' + name, b.score <= a.score + 0.15, 'score rose ' + a.score + ' -> ' + b.score + ' going from "' + list[i - 1].id + '" to "' + list[i].id + '"')
  }
}

// ----- ranking never leads with a blocked photo (3-way compare on real results) -----
{
  const pick = ['ctrl:s0', 'stranger:d1', 'ctrl:s1'].map((id) => evals.get(id)).filter(Boolean)
  if (pick.length === 3) {
    const items = pick.map((e, i) => ({ id: i, ...e }))
    const top = rank(items)[0]
    check({ id: 'rank', group: 'rank' }, 'blocked-never-ranked-first', !top.blocked, 'blocked photo ranked first')
  }
}

check({ id: 'page', group: 'page' }, 'no-page-errors', errors.length === 0, errors.slice(0, 3).join(' | '))

// ---------------- report ----------------
const out = join(tmpdir(), 'datepe-vision-results.json')
writeFileSync(out, JSON.stringify({ rows, fails }, null, 1))
const pad = (s, n) => String(s).padEnd(n).slice(0, n)
console.log('\n' + pad('case', 62) + pad('dims', 11) + pad('face', 5) + pad('pnl', 4) + pad('idD', 6) + pad('score', 6) + pad('role', 8) + pad('cap', 4) + 'signals')
for (const r of rows)
  console.log(pad(r.id, 62) + pad(r.dims, 11) + pad(r.face ?? '', 5) + pad(r.panels ?? '', 4) + pad(r.id_d ?? '', 6) + pad(r.score ?? '', 6) + pad(r.role ?? '', 8) + pad(r.cap ?? '', 4) + (r.sig ?? r.note ?? ''))
console.log('\n' + (nChecks - fails.length) + '/' + nChecks + ' checks passed, ' + fails.length + ' failed (table: ' + out + ')')
for (const f of fails) console.log('FAIL [' + f.group + '] ' + f.id + ' :: ' + f.tag + ' :: ' + f.msg)
await browser.close()
process.exit(fails.length ? 1 : 0)
