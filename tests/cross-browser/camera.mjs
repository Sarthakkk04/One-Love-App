// Camera / permission behaviour of the enrol card on every engine.
//   node tests/cross-browser/camera.mjs   (dev server on :5173, or BASE_URL=...)
// Cases (each must end in a friendly role=alert, never a hang or a raw error):
//   1. permission denied by the browser (Chromium: no fake UI -> denied by policy)
//   2. no camera device (default headless engines have none)
//   3. navigator.mediaDevices missing (insecure context / old browser), simulated
//   4. getUserMedia rejects with each DOMException name (NotAllowed, NotFound,
//      NotReadable, Overconstrained, Abort, Security, TypeError)
//   5. Chromium with a fake camera: the camera opens, the live panel shows, Cancel
//      stops every track (the camera light must go off), and unmounting does too.
import { launchAll, openApp, check, finish, step, note, unexpected, URL_DEV } from './_lib.mjs'
import { chromium, firefox } from 'playwright'

const engines = await launchAll()
const alertText = (page) => page.getByRole('alert').first().innerText({ timeout: 30000 }).catch(() => '')
const RAW = /undefined|\[object|TypeError|DOMException|NotAllowedError|NotFoundError|NotReadableError/

for (const e of engines) {
  await step(e.name + ' camera', async () => {
    // 1 + 2: whatever the engine does by default with no camera/permission. Firefox
    // (as driven by Playwright) shows a permission prompt nobody can answer and
    // exposes a fake device, so there it is covered by the pending-prompt case below.
    if (e.name !== 'firefox') {
      const page = await openApp(e.browser, { seeded: false })
      await page.getByRole('button', { name: /open camera/i }).click()
      const t = await alertText(page)
      note(e.name + ': default (no camera, no grant) alert = ' + JSON.stringify(t))
      check(t.length > 0 && !RAW.test(t), e.name + ': default no-camera failure is a friendly alert', t)
      check((await page.getByRole('button', { name: /try again/i }).count()) === 1, e.name + ': a "Try again" button is offered after a camera failure')
      check((await page.locator('.camera:not([hidden])').count()) === 0, e.name + ': the live camera panel is not left visible after a failure')
      const u = unexpected(page)
      check(u.pageErrors.length === 0, e.name + ': no uncaught page error when the camera fails', u.pageErrors)
      await page.context().close()
    }
    // 2b: the permission prompt is open and the user has not answered yet. The page
    // must show that it is waiting (disabled / busy button) so the user does not
    // click again and start a second stream.
    {
      const page = await openApp(e.browser, { seeded: false })
      await page.addInitScript(() => {
        if (!navigator.mediaDevices) Object.defineProperty(navigator, 'mediaDevices', { value: {}, configurable: true })
        navigator.mediaDevices.getUserMedia = () => new Promise(() => {})
      })
      await page.reload()
      const btn = page.getByRole('button', { name: /open camera/i })
      await btn.click()
      await page.waitForTimeout(1500)
      const busy = await page.evaluate(() => {
        const b = [...document.querySelectorAll('button')].find((x) => /open camera|try again|opening|waiting/i.test(x.textContent))
        return { disabled: !!b?.disabled, ariaBusy: b?.getAttribute('aria-busy'), text: b?.textContent.trim(), status: document.querySelector('[role=status]')?.textContent || '' }
      })
      check(busy.disabled || busy.ariaBusy === 'true' || /wait|allow|prompt|opening/i.test(busy.text + ' ' + busy.status), e.name + ': while the permission prompt is pending the button shows a waiting state (prevents double starts)', busy)
      await page.context().close()
    }
    // 3: no mediaDevices at all
    {
      const page = await openApp(e.browser, { seeded: false })
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true })
      })
      await page.reload()
      await page.getByRole('button', { name: /open camera/i }).click()
      const t = await alertText(page)
      check(/cannot open the camera|camera/i.test(t) && !RAW.test(t), e.name + ': missing navigator.mediaDevices is explained', t)
      await page.context().close()
    }
    // 4: every rejection kind
    for (const [name, wantRe] of [
      ['NotAllowedError', /blocked|allow/i],
      ['NotFoundError', /No camera/i],
      ['NotReadableError', /camera/i],
      ['OverconstrainedError', /camera/i],
      ['AbortError', /camera/i],
      ['SecurityError', /camera/i],
      ['TypeError', /camera/i],
    ]) {
      const page = await openApp(e.browser, { seeded: false })
      await page.addInitScript((n) => {
        // Playwright WebKit on Windows has no navigator.mediaDevices at all
        if (!navigator.mediaDevices) Object.defineProperty(navigator, 'mediaDevices', { value: {}, configurable: true })
        navigator.mediaDevices.getUserMedia = () => Promise.reject(Object.assign(new Error(''), { name: n }))
        // DOMException-like message left empty on purpose: a real NotReadableError
        // from Chrome has a message, Firefox's can be empty
      }, name)
      await page.reload()
      await page.getByRole('button', { name: /open camera/i }).click()
      const t = await alertText(page)
      check(wantRe.test(t) && !RAW.test(t), e.name + ': ' + name + ' gives a readable message', JSON.stringify(t))
      await page.context().close()
    }
  })
}

// 5: fake camera, Chromium engines only
const FAKE = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
async function session(channel) {
  const browser = await chromium.launch({ channel, args: FAKE })
  const ctx = await browser.newContext({ permissions: ['camera'], viewport: { width: 1000, height: 900 } })
  const page = await ctx.newPage()
  page.setDefaultTimeout(60000)
  page.errs = []
  page.on('pageerror', (er) => page.errs.push(String(er.message)))
  // record every track the app obtains, and every stop() the app itself calls
  await page.addInitScript(() => {
    window.__tracks = []
    window.__stops = 0
    const os = MediaStreamTrack.prototype.stop
    MediaStreamTrack.prototype.stop = function () {
      window.__stops++
      return os.call(this)
    }
    const g = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async (c) => {
      const s = await g(c)
      window.__tracks.push(...s.getTracks())
      return s
    }
  })
  page.states = () => page.evaluate(() => window.__tracks.map((t) => t.readyState))
  await page.goto(URL_DEV)
  await page.evaluate(() => localStorage.clear())
  await page.reload()
  return { browser, page }
}
const FACE_HINT = /see your face|closer|dark|bright|Only one/

for (const channel of ['chrome', 'msedge']) {
  if (process.env.ENGINES && !process.env.ENGINES.split(',').includes(channel)) continue
  await step(channel + ' fake camera', async () => {
    // Chrome's fake capture device sometimes ends a track by itself (no stop() from
    // the app, an 'ended' event from the UA). That is an engine flake: retry on a
    // fresh browser. (It is also a real-world case, see "camera lost" below.)
    let ok = false
    for (let attempt = 1; attempt <= 4 && !ok; attempt++) {
      let s
      try {
        s = await session(channel)
      } catch (err) {
        return note('SKIP ' + channel + ' fake camera: ' + String(err.message).split('\n')[0])
      }
      const { browser, page } = s
      await page.getByRole('button', { name: /open camera/i }).click()
      await page.locator('.camera:not([hidden])').waitFor({ timeout: 60000 })
      await page.locator('ol.steps li').first().waitFor()
      const nSteps = await page.locator('ol.steps li').count()
      await page.waitForFunction((re) => new RegExp(re).test(document.querySelector('.hint')?.textContent || ''), FACE_HINT.source, { timeout: 90000 }).catch(() => {})
      const hint = await page.locator('.hint').innerText()
      const live = await page.states()
      const stops = await page.evaluate(() => window.__stops)
      if (live.some((x) => x === 'ended') && stops === 0) {
        note(channel + ': attempt ' + attempt + ': the fake device ended its own track (engine flake), retrying on a fresh browser')
        await browser.close()
        continue
      }
      ok = true
      check(nSteps === 4, channel + ': four liveness steps shown (front, 2 random, back)', nSteps)
      check(FACE_HINT.test(hint), channel + ': hint explains that no face is visible', hint)
      check(live.length >= 1 && live.every((x) => x === 'live'), channel + ': tracks are live while enrolling', live)
      await page.getByRole('button', { name: /cancel/i }).click()
      check((await page.states()).every((x) => x === 'ended'), channel + ': Cancel stops every camera track', await page.states())
      check((await page.getByRole('button', { name: /open camera/i }).count()) === 1, channel + ': Cancel returns to the intro')
      check(page.errs.length === 0, channel + ': no uncaught page errors', page.errs)
      await browser.close()
    }
    if (!ok) note(channel + ': the fake device kept ending its own track, live-track checks skipped')

    // Camera lost mid-enrolment (webcam unplugged, permission revoked from the
    // address bar, another app took it): the browser ends the track and fires
    // 'ended'. The enrol card must say so and offer a retry, not sit on a frozen
    // picture with "We can't see your face" forever.
    for (let attempt = 1; attempt <= 3; attempt++) {
      const { browser, page } = await session(channel)
      await page.getByRole('button', { name: /open camera/i }).click()
      await page.locator('.camera:not([hidden])').waitFor({ timeout: 60000 })
      await page.waitForFunction((re) => new RegExp(re).test(document.querySelector('.hint')?.textContent || ''), FACE_HINT.source, { timeout: 90000 }).catch(() => {})
      await page.evaluate(() => {
        for (const t of window.__tracks) {
          t.stop()
          t.dispatchEvent(new Event('ended'))
        }
      })
      await page.waitForTimeout(5000)
      const st = await page.evaluate(() => ({ alert: document.querySelector('[role=alert]')?.textContent || '', hint: document.querySelector('.hint')?.textContent || '', cam: !!document.querySelector('.camera:not([hidden])') }))
      check(!!st.alert || /camera|stopp|lost|disconnect|retry|again/i.test(st.hint), channel + ': a camera that ends mid-enrolment is reported to the user (not a frozen picture with a face hint)', st)
      await browser.close()
      break
    }

    // A double click on "Open camera" starts getUserMedia twice (the button is only
    // disabled after the first call resolves). Whatever the UI ends in, no camera
    // track may be left live after the user cancels or the flow errors out.
    {
      const { browser, page } = await session(channel)
      await page.getByRole('button', { name: /open camera/i }).dblclick()
      await page.waitForTimeout(6000)
      const camVisible = (await page.locator('.camera:not([hidden])').count()) > 0
      const alert = await page.getByRole('alert').count().then((c) => (c ? page.getByRole('alert').first().innerText() : ''))
      const n = await page.evaluate(() => window.__tracks.length)
      note(channel + ': after a double click: streams=' + n + ' cameraVisible=' + camVisible + ' alert=' + JSON.stringify(alert))
      check(n <= 1, channel + ': double-clicking "Open camera" opens one stream, not several', { tracks: n, camVisible, alert })
      check(!(n > 0 && !camVisible && !alert), channel + ': double-click does not leave a hidden camera with no message', { tracks: n })
      if (camVisible) await page.getByRole('button', { name: /cancel/i }).click()
      await page.waitForTimeout(500)
      const after2 = await page.states()
      check(after2.every((x) => x === 'ended'), channel + ': after a double-click then Cancel/error no camera track is left live (a live one keeps the camera light on)', after2)
      check(page.errs.length === 0, channel + ': no uncaught page errors after the double click', page.errs)
      await browser.close()
    }
  })
}
for (const e of engines) await e.browser.close()
finish('cross-browser camera')
