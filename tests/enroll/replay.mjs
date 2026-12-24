// Replay attack: a FROZEN photo held in front of the camera (Chrome fake webcam
// fed one still frame of sample0). Which single challenges can it pass?
//   turn  -> must never pass          blink -> must never pass
//   smile -> passes with a smiling still (documented limitation)
// Also: every challenge pair the PRODUCTION default can draw contains turn or
// blink, so a frozen photo can never complete the check.
//   node tests/enroll/replay.mjs
import { URL, check, faceVideo, finish, isVerified, launch, openCamera, readLog, sleep, stored, trackHints, waitFor } from './_lib.mjs'

const still = faceVideo('still')
const b = await launch({ fakeVideo: still })

async function frozen(query, { ms, expectVerified }) {
  const ctx = await b.newContext({ permissions: ['camera'] })
  const p = await ctx.newPage()
  const errs = []
  p.on('pageerror', (e) => errs.push(e.message))
  await p.goto(URL + query)
  await p.evaluate(() => localStorage.clear())
  await p.reload()
  await trackHints(p)
  await openCamera(p).click()
  // models take 10-15 s on a cold start: the clock starts when the first
  // instruction ("Look straight..." / "Hold still...") appears
  await waitFor(async () => (await readLog(p)).some((l) => /Look straight|Hold still/.test(l.hint)), 90000, 200)
  const t0 = Date.now()
  const ok = await waitFor(() => isVerified(p), ms, 200)
  const log = await readLog(p)
  const seen = [...new Set(log.map((l) => l.hint))]
  const saved = await stored(p)
  await ctx.close()
  return { ok: !!ok, seen, saved, errs, took: Date.now() - t0 }
}

// --- single pinned challenges
for (const [q, name] of [
  ['?challenges=turn', 'turn'],
  ['?challenges=blink', 'blink'],
]) {
  const r = await frozen(q, { ms: 40000 })
  check(!r.ok, 'frozen photo does NOT pass the ' + name + ' challenge in 40 s (verified=' + r.ok + ')')
  check(r.saved === null, name + ': nothing is saved to localStorage')
  check(
    r.seen.some((h) => (name === 'turn' ? /Turn your head/ : /Blink slowly/).test(h)),
    name + ': the check did reach the ' + name + ' step (so it is the step that stops the photo)',
  )
  check(r.errs.length === 0, name + ': no page errors ' + r.errs.join('|'))
}

// --- every pair the production pool can draw
for (const q of ['?challenges=turn,smile', '?challenges=turn,blink', '?challenges=smile,blink', '?challenges=blink,turn']) {
  const r = await frozen(q, { ms: 32000 })
  check(!r.ok && r.saved === null, 'frozen photo cannot complete pair ' + q.slice(12))
}

// --- documented limitation
const s = await frozen('?challenges=smile', { ms: 40000 })
check(
  s.ok,
  'KNOWN LIMITATION (documented, not a bug): a frozen SMILING photo passes a smile-only check (' + s.took + ' ms). Safe only because production never pins; verified=' + s.ok,
)
check(s.saved !== null, 'KNOWN LIMITATION: ... and it is stored as the reference')
await b.close()
finish('replay')
