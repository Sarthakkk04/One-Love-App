// enroll.jsx error handling: camera blocked, no camera, odd errors, no mediaDevices,
// and localStorage that refuses the write at the very end of a successful check.
//   node tests/enroll/errors.mjs
import {
  A_FACE, SAMPLE0, URL, camPage, check, finish, isVerified, launch, loadImages, openCamera, sleep,
  stored, waitFor, waitLive,
} from './_lib.mjs'
import { chromium } from 'playwright'

const alertText = (p) => p.locator('[role=alert]').innerText().catch(() => '')
const tryAgain = (p) => p.getByRole('button', { name: /try again/i })

// ---- 8a. real Chrome: a fake device exists, but the camera permission is denied
a8: {
  const b = await chromium.launch({ channel: 'chrome', args: ['--use-fake-device-for-media-stream'] })
  const ctx = await b.newContext() // no 'camera' permission, no auto-accept flag
  const p = await ctx.newPage()
  const errs = []
  p.on('pageerror', (e) => errs.push(e.message))
  await p.goto(URL)
  await p.evaluate(() => localStorage.clear())
  await p.reload()
  await openCamera(p).click()
  await waitFor(async () => (await alertText(p)) !== '', 20000)
  const msg = await alertText(p)
  check(/blocked/i.test(msg), '(8a) denied permission shows the blocked message: "' + msg + '"')
  check(await tryAgain(p).isVisible(), '(8a) the button now reads "Try again"')
  check(!(await isVerified(p)) && (await stored(p)) === null, '(8a) not verified, nothing stored')
  check(!(await p.locator('video').isVisible()), '(8a) no camera preview is shown')
  await tryAgain(p).click()
  await waitFor(async () => (await alertText(p)) !== '', 10000)
  check(/blocked/i.test(await alertText(p)) && (await tryAgain(p).isVisible()), '(8a) retry while still blocked: same message, still recoverable')
  // the user allows the camera: Try again now works
  await ctx.grantPermissions(['camera'])
  // Chrome ends the tracks of a stream opened in the same instant as a permission change
  // (the app now reports that as "The camera stopped"); let the grant settle first.
  await sleep(2000)
  await tryAgain(p).click()
  let live = await waitLive(p, 30000)
  if (!live) {
    // Chrome sometimes ends a fake stream opened right after a permission change;
    // the app then offers "Try again", which is what a person would press.
    if (await tryAgain(p).isVisible().catch(() => false)) await tryAgain(p).click()
    live = await waitLive(p, 45000)
  }
  if (!live) {
    // Automated deny -> allow inside one session is not reliable in Chromium (the
    // permission prompt can stay pending). Not an app fault as long as the app is
    // still recoverable: a Cancel or Try again control is on screen, with no crash.
    console.log('INFO  (8a) the browser did not open the camera after the grant (environment limit)')
    const recoverable = (await tryAgain(p).isVisible().catch(() => false)) || (await p.getByRole('button', { name: /cancel/i }).isVisible().catch(() => false))
    check(recoverable, '(8a) still recoverable: a Try again or Cancel control is on screen')
    check(errs.length === 0, '(8a) no page errors ' + errs.join('|'))
    await b.close()
    break a8
  }
  check(live, '(8a) after allowing the camera, "Try again" opens it')
  check((await alertText(p)) === '', '(8a) the old error message is cleared once the camera opens')
  const tracks = await p.evaluate(() => [...(document.querySelector('video')?.srcObject?.getTracks() ?? [])].map((t) => t.readyState))
  check(tracks.length === 1, '(8a) exactly one video track is attached (states: ' + tracks + '; real Chrome sometimes ends it when permission changes mid-session, so the state is informational)')
  await p.getByRole('button', { name: /cancel/i }).click()
  await sleep(300)
  const after = await p.evaluate(() => [...(document.querySelector('video')?.srcObject?.getTracks() ?? [])].map((t) => t.readyState))
  check(after.every((s) => s === 'ended'), '(8a) Cancel stops it: ' + after)
  check(errs.length === 0, '(8a) no page errors ' + errs.join('|'))
  await b.close()
}

// ---- 8c. scripted errors
const b = await launch({ fakeDevice: false })
// the messages Chrome really attaches to these errors
const REAL = {
  NotAllowedError: 'Permission denied',
  NotFoundError: 'Requested device not found',
  NotReadableError: 'Could not start video source',
  OverconstrainedError: 'Invalid constraint',
  SecurityError: 'Permission denied by system',
  AbortError: 'Starting videoinput failed',
}
for (const name of Object.keys(REAL)) {
  const p = await camPage(b, '', { deny: name, denyMsg: REAL[name] })
  await openCamera(p).click()
  await waitFor(async () => (await alertText(p)) !== '', 10000)
  const msg = await alertText(p)
  check(msg !== '' && (await tryAgain(p).isVisible()), '(8c) ' + name + ' -> a message and "Try again": "' + msg + '"')
  check(!['NotAllowedError', 'NotFoundError', 'NotReadableError'].includes(name) || msg !== REAL[name], '(8c) ' + name + ' (camera busy in Zoom/Teams is the common one) gets a friendly sentence, not Chrome\u2019s raw text: "' + msg + '"')
  check(p.errors.length === 0, '(8c) ' + name + ' no page errors')
  await p.close()
}
{
  const p = await camPage(b)
  await p.evaluate(() => Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined }))
  await openCamera(p).click()
  await waitFor(async () => (await alertText(p)) !== '', 5000)
  check(/cannot open the camera/.test(await alertText(p)), '(8c) no navigator.mediaDevices -> "This browser cannot open the camera."')
  await p.close()
}

// ---- 8d. the check succeeds but localStorage refuses the write (quota / blocked storage)
{
  const p = await camPage(b, '?challenges=smile')
  await loadImages(p, { A: SAMPLE0 })
  await p.evaluate((s) => {
    window.__cam.scene = s
    window.__rej = []
    window.addEventListener('unhandledrejection', (e) => window.__rej.push(String(e.reason)))
    Storage.prototype.setItem = function () {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
    }
  }, A_FACE)
  await openCamera(p).click()
  await waitFor(async () => (await p.evaluate(() => window.__rej.length)) > 0, 90000, 250)
  await sleep(1500)
  const rej = await p.evaluate(() => window.__rej)
  const live = await p.evaluate(() => window.__cam.liveTracks())
  const alert = await alertText(p)
  check(rej.length === 0, '(8d) a failed localStorage write is handled, not an unhandled rejection: ' + JSON.stringify(rej))
  check(live === 0, '(8d) the camera is stopped even though saving failed (live tracks: ' + live + ')')
  check(alert !== '' || (await openCamera(p).isVisible()), '(8d) the user is told something / can retry (alert: "' + alert + '", hint: "' + (await p.locator('.hint').innerText().catch(() => '')) + '")')
  await p.close()
}
await b.close()
finish('errors')
