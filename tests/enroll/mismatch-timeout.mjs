// enroll.jsx restart paths, with a scripted camera whose picture the test controls.
//  (a) person A at "front", person B from the "smile" step on -> must NOT verify,
//      must restart ('The face changed...') and keep nothing.
//  (b) control: the same person throughout verifies.
//  (c) the 14 s step timeout restarts the whole check.
//  (d) the restart explanation stays on screen long enough to be read (>= 1 s).
//   node tests/enroll/mismatch-timeout.mjs
import {
  A_FACE, DEMO, SAMPLE0, camPage, check, finish, isVerified, launch, loadImages, openCamera,
  logNow, readLog, shownFor, sleep, stored, trackHints, waitFor, waitLive,
} from './_lib.mjs'

const B_FACE = { layers: [{ img: 'B', crop: [1338, 232, 513, 384], dest: [0, 0, 640, 480] }] }
const NOBODY = { layers: [] }
const b = await launch({ fakeDevice: false })

// ---------- (a) front = A, back = B ----------
{
  const p = await camPage(b, '?challenges=smile')
  await loadImages(p, { A: SAMPLE0, B: DEMO(6) })
  await trackHints(p)
  await p.evaluate(([B, none]) => {
    // the instant the SMILE step becomes current, the front print is already
    // taken from A; swap in person B, then blank the camera after the verdict.
    new MutationObserver(() => {
      const now = document.querySelector('.steps li.now')
      if (now && /smile/i.test(now.textContent) && !window.__swapped) {
        window.__swapped = performance.now()
        window.__cam.scene = B
      }
      if (/face changed/i.test(document.querySelector('.notice')?.textContent || '') && !window.__blank) {
        window.__blank = performance.now()
        window.__cam.scene = none
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true })
  }, [B_FACE, NOBODY])
  await p.evaluate((s) => (window.__cam.scene = s), A_FACE)
  await openCamera(p).click()
  const sawChange = await waitFor(() => p.evaluate(() => !!window.__blank), 45000, 100)
  check(sawChange, '(a) switching person between the front and back frames shows "The face changed"')
  await sleep(2500)
  check(!(await isVerified(p)), '(a) NOT verified when front and back frames are different people')
  check((await stored(p)) === null, '(a) nothing saved to localStorage')
  const log = await readLog(p)
  const end = await logNow(p)
  const at = log.find((l) => /face changed/i.test(l.hint))
  check(at && at.done === 0 && at.now === 0, '(a) the check restarts at step 1 (' + JSON.stringify(at && { now: at.now, done: at.done }) + ')')
  const ms = shownFor(log, /face changed/i, end)
  check(ms >= 1000, '(d) the "face changed" explanation stays readable for >= 1 s (shown for ' + ms + ' ms)')
  check(p.errors.length === 0, '(a) no page errors ' + p.errors.join('|'))
  await p.close()
}

// ---------- (b) control: same person throughout ----------
{
  const p = await camPage(b, '?challenges=smile')
  await loadImages(p, { A: SAMPLE0 })
  await p.evaluate((s) => (window.__cam.scene = s), A_FACE)
  await openCamera(p).click()
  const ok = await waitFor(() => isVerified(p), 60000, 150)
  check(ok, '(b) control: one person, front / smile / back verifies')
  await p.close()
}

// ---------- (c) 14 s step timeout ----------
{
  const p = await camPage(b, '?challenges=turn')
  await loadImages(p, { A: SAMPLE0 })
  await trackHints(p)
  await p.evaluate((s) => (window.__cam.scene = s), A_FACE)
  await openCamera(p).click()
  // the turn step is current from the moment the front frame is accepted
  const turnAt = await waitFor(async () => (await readLog(p)).find((l) => l.now === 1)?.t, 40000, 100)
  check(!!turnAt, '(c) frozen photo passes "look straight" and reaches the turn step')
  const gone = await waitFor(async () => (await readLog(p)).find((l) => /took too long/i.test(l.hint)), 30000, 200)
  check(!!gone, '(c) a stuck step times out with "That took too long"')
  if (gone) {
    const dt = gone.t - turnAt
    check(dt >= 13500 && dt <= 17500, '(c) the timeout fires about 14 s after the step started (' + dt + ' ms)')
    check(gone.now === 0 && gone.done === 0, '(c) timeout restarts from step 1')
    check(gone.steps.length === 3 && /straight/i.test(gone.steps[0]), '(c) a fresh step list is shown (' + gone.steps.length + ' steps)')
    await sleep(1500)
    const log = await readLog(p)
    const ms = shownFor(log, /took too long/i, await logNow(p))
    check(ms >= 1000, '(d) the "That took too long" explanation stays readable for >= 1 s (shown for ' + ms + ' ms)')
  }
  check(!(await isVerified(p)), '(c) still not verified')
  await p.close()
}
await b.close()
finish('mismatch-timeout')
