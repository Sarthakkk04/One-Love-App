// WebGL / GPU unavailable: TF.js (NSFWJS and the face descriptor net) must fall
// back to the WASM or CPU backend, and the decisions must stay the same. If an
// analysis does fail it must end in the friendly "Analysis failed" alert, never
// a frozen progress panel or a raw error.
//   node tests/cross-browser/fallback.mjs   (dev server on :5173)
import { chromium, firefox } from 'playwright'
import { openApp, fixtures, input, summary, check, finish, step, note, ENGINES } from './_lib.mjs'

const MODES = [
  { name: 'control', chrome: [], gl: true },
  { name: '--disable-gpu', chrome: ['--disable-gpu'] },
  { name: '--disable-webgl --disable-webgl2', chrome: ['--disable-webgl', '--disable-webgl2'] },
  { name: '--disable-gpu --disable-software-rasterizer --disable-webgl', chrome: ['--disable-gpu', '--disable-software-rasterizer', '--disable-webgl', '--disable-webgl2'] },
  { name: '--disable-3d-apis', chrome: ['--disable-3d-apis'] },
]
const outcome = (page) =>
  Promise.race([
    page.locator('article.active').first().waitFor({ timeout: 240000 }).then(() => 'report'),
    page.getByRole('alert').first().waitFor({ timeout: 240000 }).then(() => 'alert'),
  ]).catch(() => 'hang')

const control = {}
for (const channel of ['chrome', 'msedge']) {
  for (const mode of MODES) {
    const tag = channel + ' ' + mode.name
    await step(tag, async () => {
      const browser = await chromium.launch({ channel, args: mode.chrome })
      const page = await openApp(browser)
      const gl = await page.evaluate(() => {
        const c = document.createElement('canvas')
        return { webgl2: !!c.getContext('webgl2'), webgl: !!document.createElement('canvas').getContext('webgl') }
      })
      note(tag + ': webgl2=' + gl.webgl2 + ' webgl=' + gl.webgl)
      const fx = await fixtures(page)
      const got = {}
      for (const [label, file] of [['own', fx.own], ['stranger', fx.stranger], ['collage', fx.collage]]) {
        const t0 = Date.now()
        await input(page).setInputFiles(file)
        const o = await outcome(page)
        if (o === 'report') {
          got[label] = await summary(page)
          await page.getByRole('button', { name: /start over/i }).click()
        } else if (o === 'alert') {
          got[label] = { alert: await page.getByRole('alert').first().innerText() }
          // the error must not be stuck behind a spinner
          check(await page.locator('.progress').count() === 0, tag + ': no stuck progress panel after a failure (' + label + ')')
        } else {
          got[label] = { hang: true }
        }
        check(o !== 'hang', tag + ': ' + label + ' finishes (' + o + ', ' + Math.round((Date.now() - t0) / 1000) + ' s)')
        if (o === 'alert') {
          check(/Analysis failed|Could not|Please/.test(got[label].alert) && !/TypeError|undefined|\[object/.test(got[label].alert), tag + ': ' + label + ' failure message is friendly', got[label].alert)
        }
      }
      if (mode.gl) Object.assign(control, got)
      else {
        // same decisions as with a GPU
        if (got.own.chips) check(/Matches your selfie/.test(got.own.chips), tag + ': own photo still matches', got.own)
        if (got.stranger.chips) check(/Not you/.test(got.stranger.chips) && /blocked/.test(got.stranger.trust), tag + ': stranger still blocked', got.stranger)
        if (got.collage.trust) check(/blocked/.test(got.collage.trust), tag + ': collage still blocked', got.collage)
        for (const l of ['own', 'stranger', 'collage'])
          if (got[l].score != null && control[l]?.score != null) check(Math.abs(got[l].score - control[l].score) <= 0.6, tag + ': ' + l + ' score within 0.6 of the GPU result (' + got[l].score + ' vs ' + control[l].score + ')')
      }
      check(page.log.pageErrors.length === 0, tag + ': no uncaught page errors', page.log.pageErrors)
      await browser.close()
    })
  }
}

// Firefox: WebGL switched off by preference.
await step('firefox webgl off', async () => {
  let browser
  try {
    browser = await firefox.launch({ firefoxUserPrefs: { 'webgl.disabled': true, 'webgl.force-enabled': false } })
  } catch (e) {
    return note('SKIP firefox webgl off: ' + String(e.message).split('\n')[0])
  }
  const page = await openApp(browser)
  const fx = await fixtures(page)
  const gl = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'))
  note('firefox webgl.disabled: webgl2 available = ' + gl)
  for (const [label, file, want] of [['own', fx.own, /Matches your selfie/], ['stranger', fx.stranger, /Not you/]]) {
    await input(page).setInputFiles(file)
    const o = await outcome(page)
    check(o !== 'hang', 'firefox no-webgl: ' + label + ' finishes (' + o + ')')
    if (o === 'report') {
      const s = await summary(page)
      check(want.test(s.chips), 'firefox no-webgl: ' + label + ' decision unchanged', s)
      await page.getByRole('button', { name: /start over/i }).click()
    } else if (o === 'alert') {
      const t = await page.getByRole('alert').first().innerText()
      check(/Analysis failed|Could not|Please/.test(t), 'firefox no-webgl: failure is friendly', t)
    }
  }
  await browser.close()
})
void ENGINES
finish('cross-browser fallback')
