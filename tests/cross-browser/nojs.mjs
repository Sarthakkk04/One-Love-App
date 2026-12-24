// JavaScript disabled, and hostile platform conditions, on every engine.
//   node tests/cross-browser/nojs.mjs   (dev server on :5173, or BASE_URL=...)
// With JS off the page is an empty <div id="root">. A <noscript> message tells the
// visitor why; without one it is a silent blank page.
import { launchAll, openApp, check, finish, step, note, URL_DEV, input, resultsReady, SAMPLE1, unexpected } from './_lib.mjs'

const engines = await launchAll()
for (const e of engines) {
  await step(e.name + ' no-js', async () => {
    const ctx = await e.browser.newContext({ javaScriptEnabled: false })
    const page = await ctx.newPage()
    await page.goto(URL_DEV)
    const text = (await page.locator('body').innerText()).trim()
    const ns = await page.evaluate(() => !!document.querySelector('noscript') && document.querySelector('noscript').textContent.trim().length)
    note(e.name + ': visible text with JS off = ' + JSON.stringify(text))
    check(text.length > 0 || ns, e.name + ': with JavaScript off the visitor sees an explanation (a <noscript> message), not a blank page', { text, noscript: ns })
    await ctx.close()
  })

  // localStorage unavailable / throwing (Safari private mode used to throw; some
  // enterprise policies block storage): the app must still load and say what to do.
  await step(e.name + ' storage-blocked', async () => {
    const ctx = await e.browser.newContext({ viewport: { width: 1000, height: 900 } })
    const page = await ctx.newPage()
    const errs = []
    page.on('pageerror', (er) => errs.push(String(er.message)))
    await page.addInitScript(() => {
      const boom = () => {
        throw new DOMException('The operation is insecure.', 'SecurityError')
      }
      Object.defineProperty(window, 'localStorage', { get: boom, configurable: true })
    })
    await page.goto(URL_DEV)
    await page.waitForTimeout(3000)
    const body = (await page.locator('body').innerText()).trim()
    note(e.name + ': storage blocked, page text starts: ' + JSON.stringify(body.slice(0, 80)))
    check(body.length > 0, e.name + ': app still renders when localStorage access throws', { errs })
    check(errs.length === 0, e.name + ': no uncaught error when localStorage access throws', errs)
    await ctx.close()
  })

  // corrupt / hostile stored selfie
  await step(e.name + ' corrupt-storage', async () => {
    for (const [label, raw] of [
      ['not json', '{{{'],
      ['null', 'null'],
      ['wrong shape', JSON.stringify({ descriptors: 'x' })],
      ['short descriptor', JSON.stringify({ descriptors: [[1, 2, 3], [4, 5, 6]] })],
      ['NaN-ish descriptor', JSON.stringify({ descriptors: [Array(128).fill(null), Array(128).fill(null)] })],
    ]) {
      const page = await openApp(e.browser, { seeded: false })
      await page.evaluate((r) => localStorage.setItem('datepe.identity.v2', r), raw)
      await page.reload()
      await page.waitForTimeout(1500)
      const verified = await page.getByText(/Verified with your live selfie/).count()
      const enroll = await page.locator('.enroll').count()
      const pe = unexpected(page).pageErrors
      check(pe.length === 0, e.name + ': corrupt selfie (' + label + ') does not crash the page', pe)
      check(!verified || enroll === 0, e.name + ': corrupt selfie (' + label + ') consistent UI', { verified, enroll })
      if (verified) {
        // A garbage descriptor must never produce a "Matches your selfie" chip
        await input(page).setInputFiles(SAMPLE1)
        await resultsReady(page).catch(() => {})
        const t = await page.locator('article.panel').first().innerText().catch(() => '')
        check(!/Matches your selfie/.test(t), e.name + ': corrupt selfie (' + label + ') never yields "Matches your selfie"', t.slice(0, 200))
      }
      await page.context().close()
    }
  })
}
for (const e of engines) await e.browser.close()
finish('cross-browser nojs/storage')
