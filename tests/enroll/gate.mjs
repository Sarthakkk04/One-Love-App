// The upload gate in the UI: unverified users cannot analyse uploads (even when the
// hidden file input is driven directly), samples skip the match, uploads are always
// matched, corrupt storage never crashes the app, and tampering is documented.
//   node tests/enroll/gate.mjs
import { readFileSync } from 'node:fs'
import { DEMO, KEY, SAMPLE0, SAMPLE1, URL, check, finish, launch, sleep, waitFor } from './_lib.mjs'

const STRANGER = DEMO(2)
const b = await launch({ fakeDevice: false })
const ctx = await b.newContext()
const p = await ctx.newPage()
const errs = []
p.on('pageerror', (e) => errs.push(e.message))
await p.goto(URL)
await p.waitForFunction(() => window.__prints, null, { timeout: 60000 })

const setStore = async (raw) => {
  await p.evaluate(([k, raw]) => (raw === null ? localStorage.removeItem(k) : localStorage.setItem(k, raw)), [KEY, raw])
  await p.reload()
  await p.waitForFunction(() => window.__prints, null, { timeout: 60000 })
}
const verifiedUi = () => p.getByText(/Verified with your live selfie/).isVisible()
const introUi = () => p.getByText('Verify it’s you, once').isVisible()
const printsOf = (file) =>
  p.evaluate(async (b64) => {
    const arr = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    return window.__prints(URL.createObjectURL(new Blob([arr], { type: 'image/jpeg' })))
  }, readFileSync(file).toString('base64'))
const upload = async (files, { wait = 150000 } = {}) => {
  await p.locator('input[type=file]').setInputFiles(files)
  const ok = await p.waitForSelector('article.panel', { timeout: wait }).then(() => true, () => false)
  if (!ok) return { ok: false, error: await p.locator('[role=alert]').innerText().catch(() => '') }
  const panels = p.locator('article.panel')
  const out = []
  for (let i = 0; i < (await panels.count()); i++) {
    const a = panels.nth(i)
    out.push({
      chips: (await a.locator('.chips').first().innerText().catch(() => '')).replace(/\s+/g, ' '),
      trust: await a.locator('.integrity b').first().innerText().catch(() => ''),
      score: parseFloat(await a.locator('.ring b').first().innerText().catch(() => 'NaN')),
    })
  }
  await p.getByRole('button', { name: /start over/i }).click()
  return { ok: true, out }
}

// ---------- 11. corrupt storage never crashes, and is "not verified" ----------
const v128 = JSON.stringify(Array.from({ length: 127 }, () => 0.1))
const corrupt = {
  'bad json': 'not json{',
  'JSON null': 'null',
  'empty descriptors': '{"descriptors":[]}',
  'descriptors is a string': '{"descriptors":"abc"}',
  'wrong key': '{"descriptor":[[0.1]]}',
  'a 127-number descriptor': '{"descriptors":[' + v128 + ']}',
  'a 3-number descriptor': '{"descriptors":[[1,2,3]]}',
  'NaN strings (128)': '{"descriptors":[' + JSON.stringify(Array.from({ length: 128 }, () => 'NaN')) + ']}',
  'flat numbers': '{"descriptors":[1,2,3]}',
  'huge flat array (300,000 entries)': '{"descriptors":' + JSON.stringify(new Array(3e5).fill(0)) + '}',
}
const accepted = []
for (const [label, raw] of Object.entries(corrupt)) {
  await setStore(raw)
  await sleep(300)
  const alive = await p.locator('#root').innerText().then((t) => t.length > 50, () => false)
  check(alive, '(11) ' + label + ': the app still renders')
  const v = await verifiedUi()
  check(!v && (await introUi()), '(11) ' + label + ': shown as NOT verified (selfie check offered)')
  if (v) accepted.push(label)
}
check(errs.length === 0, '(11) no page errors across all corrupt values ' + errs.join('|'))

// A malformed reference that the app accepted must not wave photos through as clean.
// (distance becomes NaN: the chip says "Not you" but score.js raises no identity signal)
await setStore('{"descriptors":[[1,2,3]]}')
if (await verifiedUi()) {
  const r = await upload(SAMPLE1)
  check(r.ok, '(11) with a malformed reference a photo still gets analysed')
  const o = r.out?.[0]
  console.log('     good photo vs malformed reference -> ' + JSON.stringify(o))
  check(o && !/no integrity/i.test(o.trust), '(11) a good photo is NOT reported as "no integrity signals" when the stored reference is malformed')
  check(o && (/Not you/.test(o.chips) === /blocked/i.test(o.trust)), '(11) the "Not you" chip and the trust verdict agree')
}
// ---------- 14a. unverified: uploads refused, even via the hidden input ----------
await setStore(null)
check(!(await verifiedUi()) && (await introUi()), '(14) fresh browser: not verified, selfie check shown')
check((await p.locator('input[type=file]').count()) === 1, '(14) the hidden file input exists in the DOM (attackable surface)')
await p.locator('input[type=file]').setInputFiles(STRANGER)
await sleep(2500)
check(/Verify with a live selfie first/.test(await p.locator('[role=alert]').innerText().catch(() => '')), '(14) unverified + hidden input driven directly: refused with a message')
check((await p.locator('article.panel').count()) === 0 && (await p.locator('.progress').count()) === 0, '(14) ... and no analysis was started')
// three-photo mode through the hidden input
await p.getByRole('button', { name: /compare 3/i }).click()
await p.locator('input[type=file]').setInputFiles([SAMPLE0, SAMPLE1, STRANGER])
await sleep(2500)
check((await p.locator('article.panel').count()) === 0 && /Verify with a live selfie first/.test(await p.locator('[role=alert]').innerText().catch(() => '')), '(14) unverified + 3 files via the hidden input: refused')
// a drop event on the page does nothing without the drop zone
await p.getByRole('button', { name: /single photo/i }).click()
// samples are allowed without a selfie and skip the match
await p.getByRole('button', { name: /try an ai sample/i }).click()
await p.waitForSelector('article.panel', { timeout: 150000 })
const sc = (await p.locator('.chips').first().innerText()).replace(/\s+/g, ' ')
const st = await p.locator('.integrity b').first().innerText().catch(() => '')
check(!/Not you|Matches your selfie|selfie/i.test(sc) && !/blocked/i.test(st), '(14) AI sample photo skips the selfie match (chips: "' + sc + '", trust: "' + st + '")')
await p.getByRole('button', { name: /start over/i }).click()

// ---------- 14b. verified: every upload is matched; samples still skip ----------
const own = await printsOf(SAMPLE0)
check(own.length >= 1 && own[0].length === 128, '(14) built a reference from sample0 (' + own.length + ' face)')
await setStore(JSON.stringify({ descriptors: [own[0], own[0]], at: new Date().toISOString() }))
check(await verifiedUi(), '(14) valid stored reference -> verified UI')
const o1 = await upload(SAMPLE1)
check(o1.ok && /Matches your selfie/.test(o1.out[0].chips) && /no integrity/i.test(o1.out[0].trust), '(14) her own other photo (sample1) matches: ' + JSON.stringify(o1.out?.[0]))
const o2 = await upload(STRANGER)
check(o2.ok && /Not you/.test(o2.out[0].chips) && /blocked/i.test(o2.out[0].trust) && o2.out[0].score <= 3, '(14) a stranger is blocked and red: ' + JSON.stringify(o2.out?.[0]))
// the sample file itself, uploaded as a normal file, is matched like any upload
const o3 = await upload(SAMPLE0)
check(o3.ok && /Matches your selfie/.test(o3.out[0].chips), '(14) sample0 uploaded as a file is matched (not skipped): ' + JSON.stringify(o3.out?.[0]))
// three photos, one stranger
await p.getByRole('button', { name: /compare 3/i }).click()
const o4 = await upload([SAMPLE1, STRANGER, SAMPLE0], { wait: 300000 })
check(o4.ok && o4.out.length === 3, '(14) compare-3 analyses three photos')
if (o4.ok) {
  const blocked = o4.out.filter((x) => /blocked/i.test(x.trust))
  check(blocked.length === 1 && /Not you/.test(blocked[0].chips), '(14) compare-3: exactly the stranger is blocked: ' + JSON.stringify(o4.out.map((x) => [x.score, x.trust])))
}
await p.getByRole('button', { name: /single photo/i }).click()
// sample button while verified: no match is run on the AI sample
await p.getByRole('button', { name: /try an ai sample/i }).click()
await p.waitForSelector('article.panel', { timeout: 150000 })
const sc2 = (await p.locator('.chips').first().innerText()).replace(/\s+/g, ' ')
check(!/Not you|Matches your selfie/.test(sc2), '(14) verified: the AI sample still skips the match (chips "' + sc2 + '")')
await p.getByRole('button', { name: /start over/i }).click()

// ---------- 12. tampering (documented limitation) ----------
const strangerPrints = await printsOf(STRANGER)
await setStore(JSON.stringify({ descriptors: [strangerPrints[0], strangerPrints[0]], at: 'x' }))
const o5 = await upload(STRANGER)
check(
  o5.ok && /Matches your selfie/.test(o5.out[0].chips),
  'KNOWN LIMITATION (documented): editing localStorage to someone else\'s descriptors makes that person "match": ' + JSON.stringify(o5.out?.[0]),
)

check(errs.length === 0, 'no page errors in the whole run: ' + errs.join('|'))
await b.close()
finish('gate')
