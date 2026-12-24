// Camera lifecycle of enroll.jsx: every stream the app gets must be stopped.
//   (7a) Cancel mid-way          (7b) leaving the screen while live (sample button)
//   (7c) Cancel during "Starting the camera..." (models still loading)
//   (9)  double-click / rapid retry on "Open camera"
//   (10) success: what is stored, camera stopped, Verified UI, Redo
// Scripted canvas camera (window.__cam) records every stream and track.
//   node tests/enroll/lifecycle.mjs
import {
  A_FACE, KEY, SAMPLE0, camPage, check, finish, isVerified, launch, loadImages, openCamera,
  readLog, sleep, stored, trackHints, waitFor, waitLive,
} from './_lib.mjs'

const b = await launch({ fakeDevice: false })
const live = (p) => p.evaluate(() => window.__cam.liveTracks())
const videoTracks = (p) =>
  p.evaluate(() => [...(document.querySelector('video')?.srcObject?.getTracks() ?? [])].map((t) => t.readyState))
const cancel = (p) => p.getByRole('button', { name: /cancel/i })
const intro = (p) => p.getByText('Verify it’s you, once').isVisible()

// ---------- 7a: cancel mid-way ----------
{
  const p = await camPage(b, '?challenges=turn')
  await loadImages(p, { A: SAMPLE0 })
  await p.evaluate((s) => (window.__cam.scene = s), A_FACE)
  await openCamera(p).click()
  await waitFor(async () => /Turn your head/.test(await p.locator('.steps li.now').innerText().catch(() => '')), 40000, 100)
  check((await videoTracks(p)).join() === 'live', '(7a) mid-way: camera track is live before Cancel')
  await cancel(p).click()
  await sleep(300)
  check((await videoTracks(p)).every((s) => s === 'ended'), '(7a) Cancel ends the video track: ' + (await videoTracks(p)))
  check((await live(p)) === 0, '(7a) no live tracks left after Cancel')
  check(await intro(p), '(7a) back at the intro screen')
  check(await openCamera(p).isVisible(), '(7a) "Open camera" is offered again')
  const before = await p.evaluate(() => window.__cam.videoDraws)
  await sleep(2000)
  const after = await p.evaluate(() => window.__cam.videoDraws)
  check(after - before <= 1, '(7a) the frame loop stops after Cancel (frames pulled in 2 s: ' + (after - before) + ')')
  // reopen after cancel works and cancels cleanly again
  await openCamera(p).click()
  await waitLive(p, 30000)
  check((await p.evaluate(() => window.__cam.calls)) === 2 && (await live(p)) === 1, '(7a) re-open after cancel: exactly one live stream')
  await cancel(p).click()
  await sleep(300)
  check((await live(p)) === 0, '(7a) second Cancel also leaves zero live tracks')
  check(p.errors.length === 0, '(7a) no page errors ' + p.errors.join('|'))
  await p.close()
}

// ---------- 7b: leave the screen while the camera is live ----------
{
  const p = await camPage(b, '?challenges=turn')
  await loadImages(p, { A: SAMPLE0 })
  await p.evaluate((s) => (window.__cam.scene = s), A_FACE)
  await openCamera(p).click()
  await waitLive(p, 40000)
  check((await live(p)) === 1, '(7b) camera is live')
  // "Try an AI sample" is enabled while the camera is open: it unmounts the enrolment
  await p.getByRole('button', { name: /try an ai sample/i }).click()
  await p.waitForSelector('article.panel', { timeout: 120000 })
  await sleep(500)
  check((await live(p)) === 0, '(7b) the camera is stopped when the enrolment screen unmounts (live tracks: ' + (await live(p)) + ')')
  await p.close()
}

// ---------- 7c: cancel while the models are still loading ----------
{
  const p = await camPage(b, '?challenges=turn')
  await loadImages(p, { A: SAMPLE0 })
  await p.evaluate((s) => (window.__cam.scene = s), A_FACE)
  await openCamera(p).click()
  await cancel(p).waitFor({ timeout: 10000 })
  const t = await p.locator('.hint').innerText().catch(() => '')
  await cancel(p).click() // pressed while the hint still reads "Starting the camera..."
  await sleep(300)
  check((await live(p)) === 0, '(7c) early Cancel stops the stream (hint was "' + t + '")')
  await sleep(25000) // models finish loading in the background
  const t0 = await p.evaluate(() => window.__cam.t130)
  await sleep(3000)
  const t1 = await p.evaluate(() => window.__cam.t130)
  check(t1 - t0 === 0, '(7c) no zombie loop: the frame loop is not still ticking after an early Cancel (' + (t1 - t0) + ' ticks of the 130 ms loop in 3 s)')
  check(await intro(p), '(7c) still on the intro screen')
  check((await live(p)) === 0, '(7c) still no live tracks')
  // (7d) the zombie loop and the new loop then fight over the step list: with the
  // production random challenges the two loops hold different lists, so the list
  // on screen flips between them (only visible when the two lists differ).
  await p.evaluate(() => history.replaceState(null, '', location.pathname)) // unpinned
  await trackHints(p)
  await openCamera(p).click()
  await waitLive(p, 30000)
  await sleep(9000)
  const lists = new Set((await readLog(p)).filter((l) => l.steps.length).map((l) => l.steps.map((s) => s.replace(/^\d*/, '')).join('|')))
  check(lists.size === 1, '(7d) after an early Cancel + re-open only ONE loop drives the screen (distinct step lists shown in 9 s: ' + lists.size + '; may pass by luck when the two random lists coincide)')
  await cancel(p).click()
  await p.close()
}

// ---------- 9: double click / rapid retry ----------
for (const delay of [0, 500]) {
  const p = await camPage(b, '?challenges=turn', { delay })
  await loadImages(p, { A: SAMPLE0 })
  await p.evaluate((s) => (window.__cam.scene = s), A_FACE)
  await openCamera(p).dblclick({ delay: 20 })
  await sleep(4000)
  const calls = await p.evaluate(() => window.__cam.calls)
  check(calls === 1, '(9) double-click (stream delay ' + delay + ' ms) opens ONE camera stream (getUserMedia calls: ' + calls + ')')
  const shown = await cancel(p).isVisible()
  const alert = await p.locator('[role=alert]').innerText().catch(() => '')
  check(!alert, '(9) double-click (stream delay ' + delay + ' ms) does not end in an error screen (alert: "' + alert + '")')
  if (!shown) check((await live(p)) === 0, '(9) the camera preview is not showing, so no stream may stay running (live tracks: ' + (await live(p)) + ')')
  else await cancel(p).click()
  await sleep(500)
  check((await live(p)) === 0, '(9) after Cancel / error no stream is left running (live tracks: ' + (await live(p)) + ', started: ' + calls + ')')
  await p.close()
}

// ---------- 10: success path ----------
{
  const p = await camPage(b, '?challenges=smile')
  await loadImages(p, { A: SAMPLE0 })
  await p.evaluate((s) => (window.__cam.scene = s), A_FACE)
  await openCamera(p).click()
  const ok = await waitFor(() => isVerified(p), 60000, 150)
  check(ok, '(10) look straight / smile / look straight verifies')
  const raw = await stored(p)
  const v = JSON.parse(raw)
  check(Object.keys(v).sort().join() === 'at,descriptors', '(10) stored keys are exactly descriptors + at: ' + Object.keys(v))
  check(v.descriptors.length === 2 && v.descriptors.every((d) => d.length === 128 && d.every((n) => typeof n === 'number' && Number.isFinite(n))), '(10) exactly 2 x 128 finite numbers')
  check(!/data:|base64|blob:|\.jpg|\.png/i.test(raw) && raw.length < 6000, '(10) no image data in the stored value (' + raw.length + ' bytes)')
  check(!isNaN(Date.parse(v.at)), '(10) timestamp is a valid ISO date')
  const keys = await p.evaluate(() => [Object.keys(localStorage), Object.keys(sessionStorage)])
  check(keys[0].join() === KEY && keys[1].length === 0, '(10) only the identity key is in web storage: ' + JSON.stringify(keys))
  const idb = await p.evaluate(async () => (indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name) : []))
  console.log('     indexedDB databases: ' + JSON.stringify(idb))
  await sleep(500)
  check((await live(p)) === 0, '(10) camera stopped after success')
  check(await p.locator('.camera').count() === 0 || !(await p.locator('.camera').isVisible()), '(10) camera preview is gone')
  check(await p.getByText(/Choose photo/).isVisible(), '(10) upload zone is shown')
  const d0 = await p.evaluate(() => window.__cam.videoDraws)
  await sleep(1500)
  check((await p.evaluate(() => window.__cam.videoDraws)) === d0, '(10) frame loop has ended')
  await p.reload()
  check(await isVerified(p), '(10) verified state survives a reload')
  await loadImages(p, { A: SAMPLE0 }) // the reload reset the scripted camera
  await p.evaluate((s) => (window.__cam.scene = s), A_FACE)
  await p.getByRole('button', { name: /redo the selfie check/i }).click()
  check((await stored(p)) === null, '(10) "Redo the selfie check" removes the stored descriptors')
  check((await intro(p)) && (await openCamera(p).isVisible()) && !(await isVerified(p)), '(10) intro restored after Redo')
  // enrol again straight away (second pass in the same page, no reload)
  await openCamera(p).click()
  check(await waitFor(() => isVerified(p), 60000, 150), '(10) a second enrolment after Redo works')
  check((await p.evaluate(() => window.__cam.calls)) === 1 && (await live(p)) === 0, '(10) the second enrolment used one stream and left none running')
  check(p.errors.length === 0, '(10) no page errors ' + p.errors.join('|'))
  await p.close()
}
await b.close()
finish('lifecycle')
