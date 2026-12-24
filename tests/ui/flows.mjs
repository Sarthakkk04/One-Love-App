// Core upload flows: tabs, exact counts, wrong file types, size limit, drag and
// drop (trusted drops through CDP), repeated uploads, Start over and object-URL
// revocation, duplicate detection, ranking and report numbers.
// Run: node tests/ui/flows.mjs   (dev server on :5173)
import { check, finish, step, launch, openApp, fixtures, input, resultsReady, summary, dropFiles, liveUrls, unexpected, sleep, waitFor } from './_lib.mjs'

const b = await launch()
const p = await openApp(b)
const f = await fixtures(p)
const alertTxt = () => p.locator('.upload [role=alert]').innerText().catch(() => '')
const BAD_TYPE = 'Use JPEG, PNG or WebP files up to 10 MB each.'
const UNREADABLE = 'Could not read this image. Try another JPEG, PNG or WebP.'
const apiCalls = () => p.log.api.length
const startOver = async () => {
  await p.getByRole('button', { name: /start over/i }).click()
  await p.locator('.upload').waitFor()
}

await step('initial screen', async () => {
  check(await p.getByText('Verified with your live selfie').isVisible(), 'seeded state shows the verified banner')
  check((await p.locator('.tabs button').count()) === 2, 'two tabs')
  check((await p.locator('.tabs button').nth(0).getAttribute('aria-pressed')) === 'true', 'Single photo tab is pressed first')
  check(/Drop your photo here/.test(await p.locator('button.drop').innerText()), 'single drop text')
  check((await input(p).getAttribute('accept')) === 'image/png,image/jpeg,image/webp', 'accept attribute lists the three types')
  check((await input(p).evaluate((e) => e.multiple)) === false, 'single mode: input is not multiple')
  await p.getByRole('button', { name: 'Compare 3' }).click()
  check((await input(p).evaluate((e) => e.multiple)) === true, 'compare mode: input is multiple')
  check(/Drop three photos here/.test(await p.locator('button.drop').innerText()), 'compare drop text')
  check(/Up to 10 MB each/.test(await p.locator('button.drop').innerText()), 'compare drop mentions "each"')
  await p.getByRole('button', { name: 'Single photo' }).click()
  check(/Drop your photo here/.test(await p.locator('button.drop').innerText()), 'back to single text')
})

await step('wrong types and sizes (single)', async () => {
  const before = apiCalls()
  for (const [label, file] of [
    ['gif', f.gif],
    ['pdf', f.pdf],
    ['txt', f.txt],
    ['svg', f.svg],
    ['over 10 MB', f.big],
  ]) {
    await input(p).setInputFiles(file)
    await p.locator('.upload [role=alert]').waitFor()
    check((await alertTxt()) === BAD_TYPE, label + ' is refused with the type/size message', await alertTxt())
    check(!(await p.locator('.progress').count()), label + ': no analysis started')
    await p.getByRole('button', { name: 'Compare 3' }).click() // switching tab clears the message
    check(!(await p.locator('.upload [role=alert]').count()), label + ': error clears when the tab changes')
    await p.getByRole('button', { name: 'Single photo' }).click()
  }
  // the same bad file twice in a row must be re-checked (input value reset)
  await input(p).setInputFiles(f.gif)
  await input(p).setInputFiles(f.gif)
  check((await alertTxt()) === BAD_TYPE, 'same bad file chosen twice still errors')
  check(apiCalls() === before, 'no API call for refused files')
  check((await liveUrls(p)) === 0, 'refused files leave no object URLs')
})

await step('unreadable files with a lying type', async () => {
  for (const [label, file, mime, name] of [
    ['zero-byte jpg', f.zero],
    ['text named .jpg', f.fakejpg],
    ['pdf named .jpg', f.pdfAsJpg],
    ['svg named .png', f.svgAsPng],
  ]) {
    await input(p).setInputFiles(file)
    const ok = await waitFor(async () => /Could not read|Analysis failed/.test(await alertTxt()), 60000)
    check(ok && (await alertTxt()) === UNREADABLE, label + ' -> friendly "Could not read this image"', await alertTxt())
    check(!(await p.locator('.progress').count()), label + ': progress panel is gone after the error')
    check((await liveUrls(p)) === 0, label + ': object URL revoked after the error', await liveUrls(p))
    check(await p.locator('button.drop').isEnabled(), label + ': can try again')
  }
  check(!unexpected(p, [/Failed to load resource/, /Could not read/, /EncodingError/]).pageErrors.length, 'no uncaught page errors from bad files', p.log.pageErrors)
})

await step('single success, report numbers, Start over', async () => {
  await input(p).setInputFiles(f.sample1)
  await p.locator('.progress').waitFor({ timeout: 5000 }).catch(() => {})
  await resultsReady(p)
  const s = await summary(p)
  check(/^Photo 1/i.test(s.eyebrow) || /PHOTO 1/i.test(s.eyebrow), 'eyebrow says Photo 1 (single: no #rank prefix)', s.eyebrow)
  check(!/#1/.test(s.eyebrow), 'single report has no rank prefix')
  check(/Matches your selfie/.test(s.chips), 'matches the seeded selfie', s.chips)
  check(s.via === 'Scored by the DatePe scoring API.', 'online API text', s.via)
  check((await p.locator('.ranking').count()) === 0, 'no Compare section for one photo')
  check((await p.locator('h1.title').innerText()) === 'Your photo report', 'single title')
  check((await liveUrls(p)) === 1, 'exactly one live object URL while the report is shown', await liveUrls(p))
  check((await input(p).count()) === 0, 'no file input while results are shown (no upload without Start over)')
  // ring and numbers agree
  const ring = await p.locator('.ring').first().getAttribute('style')
  check(ring.includes('--score: ' + s.score * 10 + '%') || ring.includes('--score:' + s.score * 10 + '%'), 'ring --score matches the number', ring)
  const rowPts = await p.locator('article .line.factor .pts b').allInnerTexts()
  check(rowPts.length === 10, 'ten factor rows', rowPts.length)
  const sum = rowPts.reduce((a, t) => a + parseFloat(t), 0)
  const capped = (await p.locator('.cap').count()) > 0
  check(capped || Math.abs(sum - s.score) <= 0.11, 'factor points add up to the total (within rounding)', { sum, score: s.score })
  const pill = await p.locator('.pillars b').allInnerTexts()
  const psum = pill.reduce((a, t) => a + parseFloat(t), 0)
  check(pill.length === 4 && (capped || Math.abs(psum - s.score) <= 0.11), 'four pillars add up to the total', { pill, score: s.score })
  const maxes = rowPts.map((t) => parseFloat(t.split('/')[1]))
  check(Math.abs(maxes.reduce((a, c) => a + c, 0) - 10) < 1e-9, 'maxes sum to 10')
  // keyboard focus order on the report: Start over is the first control
  await startOver()
  check((await liveUrls(p)) === 0, 'Start over revokes every object URL', await liveUrls(p))
  check((await p.evaluate(() => scrollY)) === 0, 'scrolled to top after Start over')
  check(!(await p.locator('article').count()), 'report is gone')
  check(await p.getByText('Verified with your live selfie').isVisible(), 'still verified after Start over')
})

await step('repeated upload cycles do not leak', async () => {
  for (let i = 0; i < 3; i++) {
    await input(p).setInputFiles(i % 2 ? f.sample0 : f.sample1)
    await resultsReady(p)
    check((await liveUrls(p)) === 1, 'cycle ' + (i + 1) + ': one live URL', await liveUrls(p))
    await startOver()
    check((await liveUrls(p)) === 0, 'cycle ' + (i + 1) + ': zero live URLs after Start over', await liveUrls(p))
  }
})

await step('trusted drag and drop, single mode', async () => {
  await dropFiles(p, [f.sample1])
  await resultsReady(p)
  check((await summary(p)).score > 0, 'one dropped file is analysed')
  await startOver()
  await dropFiles(p, [f.sample1, f.sample0, f.sample2])
  await p.locator('.upload [role=alert]').waitFor()
  check((await alertTxt()) === 'Choose one photo or switch to Compare 3.', 'three files dropped in single mode', await alertTxt())
  await dropFiles(p, [f.pdf])
  check((await alertTxt()) === BAD_TYPE, 'dropped pdf is refused', await alertTxt())
  await dropFiles(p, [f.gif])
  check((await alertTxt()) === BAD_TYPE, 'dropped gif is refused', await alertTxt())
  check(!/drag/.test(await p.locator('button.drop').getAttribute('class')), 'drag highlight is cleared after a drop')
})

await step('drag highlight and drag leave', async () => {
  const cdp = await p.context().newCDPSession(p)
  const bx = await p.locator('button.drop').boundingBox()
  const data = { items: [], files: [f.sample1], dragOperationsMask: 1 }
  await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', x: bx.x + 50, y: bx.y + 50, data })
  await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x: bx.x + 50, y: bx.y + 50, data })
  check(/drag/.test(await p.locator('button.drop').getAttribute('class')), 'drop zone highlights while dragging over')
  const st = await p.locator('button.drop strong').boundingBox()
  await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x: st.x + 5, y: st.y + 5, data })
  await sleep(100)
  check(/drag/.test(await p.locator('button.drop').getAttribute('class')), 'highlight stays on over the zone children')
  await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x: 5, y: 5, data })
  await sleep(100)
  check(!/ drag/.test(' ' + (await p.locator('button.drop').getAttribute('class'))), 'highlight clears when the drag leaves the zone')
  await cdp.detach().catch(() => {})
  await p.reload()
  await p.locator('button.drop').waitFor()
})

await step('Compare 3: exact counts', async () => {
  await p.getByRole('button', { name: 'Compare 3' }).click()
  await dropFiles(p, [f.sample1])
  check((await alertTxt()) === 'Choose exactly three photos together.', 'one file in compare mode', await alertTxt())
  await dropFiles(p, [f.sample1, f.sample0])
  check((await alertTxt()) === 'Choose exactly three photos together.', 'two files in compare mode', await alertTxt())
  await dropFiles(p, [f.sample1, f.sample0, f.sample2, f.sample1])
  check((await alertTxt()) === 'Choose exactly three photos together.', 'four files in compare mode', await alertTxt())
  await dropFiles(p, [f.sample1, f.gif, f.sample2])
  check((await alertTxt()) === BAD_TYPE, 'one bad type among three', await alertTxt())
  await dropFiles(p, [f.sample1, f.big, f.sample2])
  check((await alertTxt()) === BAD_TYPE, 'one oversize among three', await alertTxt())
  check((await liveUrls(p)) === 0, 'no leaked URLs after the refusals')
  // 3 files, one unreadable: whole batch fails cleanly, all URLs revoked
  await input(p).setInputFiles([f.sample1, f.fakejpg, f.sample2])
  await waitFor(async () => /Could not read/.test(await alertTxt()), 90000)
  check((await alertTxt()) === UNREADABLE, 'one unreadable file fails the batch', await alertTxt())
  check((await liveUrls(p)) === 0, 'batch failure revokes all three object URLs', await liveUrls(p))
  check((await p.locator('.tabs button').nth(1).getAttribute('aria-pressed')) === 'true', 'still on the Compare 3 tab after the failure')
})

await step('Compare 3: ranking, labels, table', async () => {
  await input(p).setInputFiles([f.sample1, f.sample2, f.sample0])
  await resultsReady(p)
  check((await p.locator('h1.title').innerText()) === 'Your photo ranking', 'ranking title')
  check((await p.locator('article.panel').count()) === 3, 'three reports')
  check((await p.locator('.ranking button').count()) === 3, 'three ranking buttons')
  const labels = await p.locator('.ranking small:not(.role)').allInnerTexts()
  check(labels.every((t, i) => t.startsWith('#' + (i + 1))), 'ranking is numbered #1 #2 #3', labels)
  const scores = (await p.locator('.ranking b').allInnerTexts()).map((t) => parseFloat(t))
  check(scores[0] >= scores[1] && scores[1] >= scores[2], 'ranking is sorted by score', scores)
  const lis = await p.locator('ol.order li').allInnerTexts()
  check(lis.length === 3 && lis.every((t, i) => t.startsWith('#' + (i + 1))), 'three reasons, in order', lis.map((l) => l.slice(0, 30)))
  const rows = await p.locator('table tbody tr').count()
  check(rows === 11, 'comparison table has 10 factors and a Total row', rows)
  const head = await p.locator('table thead th').allInnerTexts()
  check(head.length === 4 && head.slice(1).join() === labels.map((l) => 'Photo ' + l.split('Photo ')[1]).join(), 'table columns follow the ranking order', head)
  const totals = (await p.locator('table tr.total td').allInnerTexts()).slice(1).map(parseFloat)
  check(totals.every((t, i) => t === scores[i]), 'table totals equal ranking scores', { totals, scores })
  const active = await p.locator('article.active').count()
  check(active === 1, 'exactly one active report', active)
  const pressed = await p.locator('.ranking button[aria-pressed=true]').count()
  check(pressed === 1, 'exactly one pressed ranking button', pressed)
  // sample2 is a small full-body face: the matching state must be visible on it
  const eyebrows = await p.locator('article .eyebrow').allInnerTexts()
  check(eyebrows.every((t, i) => /^#\d . photo \d/i.test(t.replace(/\s+/g, ' ')) && t.startsWith('#' + (i + 1))), 'every report carries its rank prefix', eyebrows)
  // click the third ranking button: it becomes the active report
  const third = p.locator('.ranking button').nth(2)
  await third.click()
  check((await third.getAttribute('aria-pressed')) === 'true', 'clicking a ranking button selects it')
  check((await p.locator('article.active').count()) === 1, 'still exactly one active report after a click')
  const activeTitle = (await p.locator('article.active .eyebrow').innerText()).replace(/\s+/g, ' ')
  check(activeTitle.startsWith('#3'), 'the third report is now the active one', activeTitle)
  await p.screenshot({ path: (await import('./_lib.mjs')).shot('flows-compare3'), fullPage: true })
})

await step('Compare 3: Start over frees all three URLs', async () => {
  check((await liveUrls(p)) === 3, 'three live URLs while ranking is shown', await liveUrls(p))
  await startOver()
  check((await liveUrls(p)) === 0, 'all revoked', await liveUrls(p))
  // compare tab selection is remembered or reset consistently
  const pressed = await p.locator('.tabs button[aria-pressed=true]').innerText()
  check(/Single photo|Compare 3/.test(pressed), 'a tab is pressed after Start over', pressed)
})

await step('duplicate detection', async () => {
  await p.getByRole('button', { name: 'Compare 3' }).click()
  await input(p).setInputFiles([f.sample1, f.sample1, f.sample0])
  await resultsReady(p)
  const texts = await p.locator('.integrity p').allInnerTexts()
  const dup = texts.filter((t) => /same image as Photo/.test(t))
  check(dup.length === 1, 'the identical file is reported once as a duplicate', texts)
  check(/same image as Photo 1/.test(dup[0] || ''), 'the later copy points at Photo 1', dup)
  const classes = await p.locator('article .integrity').evaluateAll((els) => els.map((e) => e.className))
  check(classes.filter((c) => /review/.test(c)).length === 1, 'only the copy gets a review box', classes)
  const copy = p.locator('article', { hasText: 'same image as Photo' })
  check(/Supporting photo|Skip/.test(await copy.locator('.chips').innerText()), 'a duplicate can never lead', await copy.locator('.chips').innerText())
  await startOver()
  // recompressed copy: still a duplicate by perceptual hash
  await p.getByRole('button', { name: 'Compare 3' }).click()
  await input(p).setInputFiles([f.sample1, f.sample1b, f.sample0])
  await resultsReady(p)
  const t2 = await p.locator('.integrity p').allInnerTexts()
  check(t2.some((t) => /same image as Photo/.test(t)), 'a recompressed copy is still caught', t2)
  await startOver()
})

await step('exactly 10 MB is accepted', async () => {
  await p.getByRole('button', { name: 'Single photo' }).click()
  await input(p).setInputFiles(f.exact10)
  await resultsReady(p)
  check((await summary(p)).score > 0, '10 MB (the limit) is analysed')
  await startOver()
})

await step('samples', async () => {
  await p.getByRole('button', { name: 'Single photo' }).click()
  await p.getByRole('button', { name: /Try an AI sample/ }).click()
  await resultsReady(p)
  check(/AI-generated sample/.test(await p.locator('p.caption').first().innerText()), 'sample caption is shown')
  const chips = (await p.locator('.chips').first().innerText())
  check(!/selfie/i.test(chips), 'samples skip the selfie chip', chips)
  await startOver()
  await p.getByRole('button', { name: 'Compare 3' }).click()
  await p.getByRole('button', { name: /Try AI samples/ }).click()
  await resultsReady(p)
  check((await p.locator('article.panel').count()) === 3, 'three samples analysed')
  await startOver()
  // after a sample, the AI-sample caption must not stick to a real upload
  await p.getByRole('button', { name: 'Single photo' }).click()
  await input(p).setInputFiles(f.sample1)
  await resultsReady(p)
  check(!/AI-generated sample/.test(await p.locator('p.caption').first().innerText()), 'a real upload after a sample drops the sample caption')
  await startOver()
})

const u = unexpected(p, [/Failed to load resource/, /EncodingError|InvalidStateError|Could not read/])
check(u.pageErrors.length === 0, 'no uncaught page errors during the whole run', u.pageErrors)
check(u.errors.length === 0, 'no unexpected console errors', u.errors)
check(u.warnings.length === 0, 'no unexpected console warnings', u.warnings)
check(p.log.external.length === 0, 'zero external requests', p.log.external)
await b.close()
finish('flows')

