// Slow-network and offline robustness of the sub-path deploy (http://127.0.0.1:9182/One-Love-App/).
//   - Fast 3G (DevTools preset: 1.6 Mbit/s down, 562 ms RTT), cold cache, gzip like Pages:
//     "Try an AI sample" must finish in a sane time and show progress the whole way.
//   - Offline after load: the analysis must fail with a readable message, not spin forever.
//   node tests/deploy/slow-network.mjs      (about 2-5 minutes)
import { buildSite, check, finish, instrument, launch, mkdirp, pagesServer, sleep, SUB, WORK } from './_lib.mjs'

mkdirp(WORK)
const built = buildSite('slow', SUB)
const srv = await pagesServer({ dir: built.site, port: 9182, prefix: '/One-Love-App' })
const U = srv.origin + SUB
const browser = await launch()
const FAST3G = { offline: false, latency: 562.5, downloadThroughput: (1.6 * 1024 * 1024 * 0.9) / 8, uploadThroughput: (750 * 1024 * 0.9) / 8 }
const SANE_MS = 240000 // 4 minutes: beyond this a user has left

try {
  // ------------------------------------------------------------------ Fast 3G
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } })
    const page = await ctx.newPage()
    const rec = instrument(page, srv.origin)
    const cdp = await ctx.newCDPSession(page)
    await cdp.send('Network.enable')
    let wire = 0
    cdp.on('Network.loadingFinished', (e) => (wire += e.encodedDataLength))
    await cdp.send('Network.emulateNetworkConditions', FAST3G)
    const t0 = Date.now()
    await page.goto(U, { waitUntil: 'load', timeout: 120000 })
    await page.locator('h1').waitFor()
    const tLoad = Date.now() - t0
    console.log('INFO  Fast 3G: page interactive in ' + (tLoad / 1000).toFixed(1) + ' s, ' + (wire / 1048576).toFixed(2) + ' MB on the wire')
    check(tLoad < 30000, 'Fast 3G: landing page usable in < 30 s (' + (tLoad / 1000).toFixed(1) + ' s)')
    const t1 = Date.now()
    await page.getByRole('button', { name: /try an ai sample/i }).click()
    await page.locator('.progress').waitFor({ timeout: 10000 })
    check(true, 'Fast 3G: progress UI appears immediately after the click (' + (Date.now() - t1) + ' ms)')
    // progress must keep showing, with a live step label, until the result arrives
    const seen = new Set()
    let done = false
    let progressGaps = 0
    while (Date.now() - t1 < SANE_MS && !done) {
      const has = await page.locator('.progress').count()
      if (has) seen.add(await page.locator('.progress li.now').first().innerText().catch(() => ''))
      done = (await page.locator('article.panel').count()) > 0
      if (!has && !done) progressGaps++
      await sleep(1000)
    }
    const total = (Date.now() - t1) / 1000
    console.log('INFO  Fast 3G: first AI-sample analysis took ' + total.toFixed(1) + ' s; steps seen: ' + JSON.stringify([...seen]) + '; total on the wire ' + (wire / 1048576).toFixed(2) + ' MB')
    check(done, 'Fast 3G: first analysis completes within ' + SANE_MS / 1000 + ' s (took ' + total.toFixed(1) + ' s)')
    check(total < 90, 'Fast 3G: first analysis within 90 s (took ' + total.toFixed(1) + ' s) - a user staring at a spinner this long often leaves')
    check(progressGaps <= 2, 'Fast 3G: the progress panel never disappears mid-way (gaps: ' + progressGaps + ')')
    check(seen.size >= 1 && ![...seen].every((s) => s === ''), 'Fast 3G: progress shows a named step')
    if (done) check(await page.getByText('Scored in your browser (API offline)').first().isVisible(), 'Fast 3G: result labelled as local scoring')
    check(rec.pageErrors.length === 0, 'Fast 3G: no uncaught errors', rec.pageErrors)
    check(rec.responses.filter((r) => r.status >= 400 && r.method === 'GET').length === 0, 'Fast 3G: no 4xx on GET')
    check(rec.failed.length === 0, 'Fast 3G: no failed requests', rec.failed)
    // second run on the same page: everything cached, must be fast
    await page.getByRole('button', { name: /start over/i }).click()
    const t2 = Date.now()
    await page.getByRole('button', { name: /try an ai sample/i }).click()
    await page.waitForSelector('article.panel', { timeout: 120000 })
    check(Date.now() - t2 < 30000, 'Fast 3G: second analysis (models already loaded) is quick: ' + ((Date.now() - t2) / 1000).toFixed(1) + ' s')
    await ctx.close()
  }

  // ------------------------------------------------- Fast 3G, cold, camera path
  {
    const ctx = await browser.newContext()
    const page = await ctx.newPage()
    const cdp = await ctx.newCDPSession(page)
    await cdp.send('Network.emulateNetworkConditions', FAST3G)
    await page.goto(U, { timeout: 120000 })
    await page.getByRole('button', { name: /open camera/i }).waitFor()
    const t = Date.now()
    await page.getByRole('button', { name: /open camera/i }).click()
    // no webcam in this context: the error must appear at once, not after the models download
    await page.getByRole('alert').waitFor({ timeout: 20000 })
    check(Date.now() - t < 15000, 'Fast 3G: a missing camera is reported before any model download (' + (Date.now() - t) + ' ms)')
    await ctx.close()
  }

  // ------------------------------------------------------------ offline mid-way
  {
    const ctx = await browser.newContext()
    const page = await ctx.newPage()
    const rec = instrument(page, srv.origin)
    await page.goto(U)
    await page.locator('h1').waitFor()
    await ctx.setOffline(true)
    await page.getByRole('button', { name: /try an ai sample/i }).click()
    const outcome = await Promise.race([
      page.getByRole('alert').waitFor({ timeout: 60000 }).then(() => 'alert'),
      page.waitForSelector('article.panel', { timeout: 60000 }).then(() => 'result'),
    ]).catch(() => 'stuck')
    check(outcome === 'alert', 'Offline before the models are fetched: readable error, not an endless spinner (outcome: ' + outcome + ')')
    if (outcome === 'alert') {
      const msg = await page.getByRole('alert').innerText()
      console.log('INFO  offline message: ' + msg)
      check(/failed|offline|network|reload/i.test(msg), 'Offline: message is understandable: "' + msg + '"')
      check(await page.getByRole('button', { name: /try an ai sample/i }).isEnabled(), 'Offline: the sample button is usable again (not stuck busy)')
    }
    check(rec.pageErrors.length === 0, 'Offline: no uncaught page errors', rec.pageErrors)
    // coming back online, retry works without a reload
    await ctx.setOffline(false)
    await page.getByRole('button', { name: /try an ai sample/i }).click().catch(() => {})
    const back = await page.waitForSelector('article.panel', { timeout: 120000 }).then(() => true, () => false)
    check(back, 'Back online: the same page recovers and analyses without a reload (a failed model load must not be cached forever)')
    await ctx.close()
  }
} catch (e) {
  check(false, 'script crashed: ' + (e.stack || e))
} finally {
  await browser.close()
  await srv.close()
}
finish('deploy/slow-network')
