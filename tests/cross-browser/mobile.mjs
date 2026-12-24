// Mobile emulation (iPhone 13 and Pixel 7 device descriptors) on every engine:
// layout (no horizontal overflow, nothing clipped off the right edge), tap target
// size of the primary controls, the unverified enrol card, the "How it works"
// dialog, a full analysis and the 3-photo comparison on a phone-sized screen.
//   node tests/cross-browser/mobile.mjs   (dev server on :5173)
import { launchAll, openApp, devices, input, resultsReady, check, finish, step, note, fixtures, SAMPLE0, SAMPLE1, SAMPLE2, OUT } from './_lib.mjs'
import { join } from 'node:path'

const engines = await launchAll()
const overflowers = (page) =>
  page.evaluate(() => {
    const W = document.documentElement.clientWidth
    const out = []
    for (const el of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden') continue
      const r = el.getBoundingClientRect()
      if (!r.width || r.right <= W + 1) continue
      let p = el.parentElement,
        clipped = false
      while (p && p !== document.body) {
        const o = getComputedStyle(p).overflowX
        if (o !== 'visible' && p.getBoundingClientRect().right <= W + 1) {
          clipped = true
          break
        }
        p = p.parentElement
      }
      if (!clipped && !el.closest('dialog:not([open])')) out.push(el.tagName.toLowerCase() + '.' + (el.className?.baseVal ?? el.className) + ' right=' + Math.round(r.right))
    }
    return out.slice(0, 6)
  })

for (const e of engines) {
  for (const dev of ['iPhone 13', 'Pixel 7']) {
    const tag = e.name + '/' + dev
    await step(tag, async () => {
      const d = { ...devices[dev] }
      // Firefox cannot emulate isMobile; keep viewport, UA, DPR and touch.
      if (e.name === 'firefox') delete d.isMobile
      let page
      try {
        page = await openApp(e.browser, { seeded: false, ctxOpts: d })
      } catch (err) {
        return note('SKIP ' + tag + ': ' + String(err.message).split('\n')[0])
      }
      const vw = d.viewport.width
      // --- unverified: enrol card ---
      const enrolCard = page.getByText(/Verify it.s you, once/)
      await enrolCard.waitFor({ timeout: 60000 }).catch(() => {})
      check(await enrolCard.isVisible(), tag + ': unverified shows the enrol card')
      check((await page.evaluate(() => document.documentElement.scrollWidth)) <= vw, tag + ': no horizontal overflow when unverified', await page.evaluate(() => document.documentElement.scrollWidth))
      let ov = await overflowers(page)
      check(ov.length === 0, tag + ': nothing sticks out past the right edge (unverified)', ov)
      const open = page.getByRole('button', { name: /open camera/i })
      const box = await open.boundingBox()
      check(box && box.height >= 40 && box.width >= 40, tag + ': "Open camera" is a usable tap target', box)
      // camera: no device in a headless run -> must fail with the friendly text, not hang.
      // Engines differ in what a headless run does (Firefox waits on a prompt, nobody
      // answers), so the failure is injected; camera.mjs covers the real engine paths.
      await page.evaluate(() => {
        if (!navigator.mediaDevices) Object.defineProperty(navigator, 'mediaDevices', { value: {}, configurable: true })
        navigator.mediaDevices.getUserMedia = () => Promise.reject(Object.assign(new Error('x'), { name: 'NotFoundError' }))
      })
      await open.click()
      const alert = await page.getByRole('alert').first().innerText({ timeout: 20000 }).catch(() => '')
      check(/camera/i.test(alert) && !/undefined|\[object|TypeError/.test(alert), tag + ': camera failure is friendly', alert)
      // refuse upload while unverified
      await input(page).setInputFiles(SAMPLE1)
      await page.getByText('Verify with a live selfie first').waitFor({ timeout: 10000 }).then(
        () => check(true, tag + ': upload refused until verified'),
        () => check(false, tag + ': upload refused until verified'),
      )
      // --- verified ---
      await page.evaluate(([k, d]) => localStorage.setItem(k, JSON.stringify({ descriptors: d })), ['datepe.identity.v2', (await import('./_lib.mjs')).SELFIE.descriptors])
      await page.reload()
      await page.getByText(/Verified with your live selfie/).waitFor()
      check((await page.evaluate(() => document.documentElement.scrollWidth)) <= vw, tag + ': no horizontal overflow when verified')
      ov = await overflowers(page)
      check(ov.length === 0, tag + ': nothing sticks out (verified)', ov)
      const drop = await page.locator('button.drop').boundingBox()
      check(drop && drop.width <= vw && drop.height >= 80, tag + ': drop zone fits the screen', drop)
      // dialog
      await page.getByRole('button', { name: /how it works/i }).click()
      const dlg = await page.locator('dialog[open]').boundingBox()
      check(dlg && dlg.width <= vw + 1, tag + ': "How it works" dialog fits the width', dlg)
      const closeBox = await page.locator('dialog[open] button[aria-label=Close]').boundingBox()
      check(closeBox && closeBox.x >= 0 && closeBox.x + closeBox.width <= vw, tag + ': dialog close button reachable', closeBox)
      await page.locator('dialog[open] button[aria-label=Close]').click()
      // single photo run
      await input(page).setInputFiles(SAMPLE1)
      await resultsReady(page)
      check((await page.evaluate(() => document.documentElement.scrollWidth)) <= vw, tag + ': report has no horizontal overflow')
      ov = await overflowers(page)
      check(ov.length === 0, tag + ': nothing sticks out in the report', ov)
      check(await page.getByText('Matches your selfie').first().isVisible(), tag + ': matches your selfie on mobile')
      await page.screenshot({ path: join(OUT, 'mobile-' + e.name + '-' + dev.replace(' ', '') + '-report.png'), fullPage: true })
      await page.getByRole('button', { name: /start over/i }).click()
      // compare 3
      await page.getByRole('button', { name: /Compare 3/ }).click()
      await input(page).setInputFiles([SAMPLE1, SAMPLE2, SAMPLE0])
      await resultsReady(page)
      check((await page.evaluate(() => document.documentElement.scrollWidth)) <= vw, tag + ': compare view has no horizontal overflow', await page.evaluate(() => document.documentElement.scrollWidth))
      ov = await overflowers(page)
      check(ov.length === 0, tag + ': nothing sticks out in the compare view', ov)
      const order = await page.locator('.ranking small:not(.role)').allTextContents()
      check(order.length === 3, tag + ': three ranked photos', order)
      await page.screenshot({ path: join(OUT, 'mobile-' + e.name + '-' + dev.replace(' ', '') + '-compare.png'), fullPage: true })
      const errs = page.log.pageErrors
      check(errs.length === 0, tag + ': no page errors', errs)
      await page.context().close()
    })
  }
}
void fixtures
for (const e of engines) await e.browser.close()
finish('cross-browser mobile')

