// "How it works" dialog: open/close/Escape/focus return, keyboard, small screens,
// and whether its text matches score.js (factor list, caps, thresholds).
// Run: node tests/ui/dialog.mjs   (dev server on :5173)
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { check, finish, step, launch, openApp, fixtures, input, resultsReady, unexpected, sleep, shot, ROOT, overflowers } from './_lib.mjs'
import { spec, MAIN_AT, USABLE_AT, MIN_SIDE, IDENTITY } from '../../score.js'

const b = await launch()
const p = await openApp(b)
const f = await fixtures(p)
const trigger = p.getByRole('button', { name: /how it works/i })
const dlg = p.locator('dialog')
const isOpen = () => dlg.evaluate((d) => d.open)

await step('open / close / Escape / focus return', async () => {
  check(!(await isOpen()), 'closed at load')
  await trigger.click()
  check(await isOpen(), 'opens on click')
  check((await dlg.getAttribute('aria-label')) === 'How it works', 'dialog has an accessible name')
  const focus = await p.evaluate(() => document.activeElement?.getAttribute('aria-label') || document.activeElement?.tagName)
  check(focus === 'Close', 'focus starts on the Close button', focus)
  await p.keyboard.press('Escape')
  check(!(await isOpen()), 'Escape closes it')
  const back = await p.evaluate(() => document.activeElement?.textContent.trim())
  check(/How it works/.test(back), 'focus returns to the trigger after Escape', back)
  await trigger.click()
  await dlg.getByRole('button', { name: 'Close' }).click()
  check(!(await isOpen()), 'Close button closes it')
  const back2 = await p.evaluate(() => document.activeElement?.textContent.trim())
  check(/How it works/.test(back2), 'focus returns to the trigger after the Close button', back2)
  // open/close repeatedly
  for (let i = 0; i < 5; i++) {
    await trigger.click()
    await p.keyboard.press('Escape')
  }
  check(!(await isOpen()), 'five quick open/close cycles end closed')
  // clicking the trigger twice: showModal on an open dialog throws InvalidStateError
  await trigger.click()
  const err0 = p.log.pageErrors.length
  await p.evaluate(() => document.querySelector('header > button').click())
  check(p.log.pageErrors.length === err0, 'a second open request while open does not throw', p.log.pageErrors.slice(err0))
  await p.keyboard.press('Escape')
})

await step('keyboard: Tab is trapped inside the open dialog', async () => {
  await trigger.focus()
  await p.keyboard.press('Enter')
  check(await isOpen(), 'Enter on the trigger opens it')
  const seen = new Set()
  for (let i = 0; i < 6; i++) {
    await p.keyboard.press('Tab')
    // BODY = focus went to the browser's own UI (address bar), which is what a modal dialog allows
    seen.add(await p.evaluate(() => (document.querySelector('dialog').contains(document.activeElement) || document.activeElement === document.body ? 'in' : 'OUT:' + document.activeElement?.tagName)))
  }
  check([...seen].every((s) => s === 'in'), 'focus never lands on a page element outside the open dialog', [...seen])
  await p.keyboard.press('Escape')
  await trigger.focus()
  await p.keyboard.press('Space')
  check(await isOpen(), 'Space on the trigger opens it')
  await p.keyboard.press('Escape')
})

await step('text matches score.js', async () => {
  await trigger.click()
  const text = (await dlg.innerText()).replace(/\s+/g, ' ')
  // factor list
  const lines = (await dlg.locator('.line').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())
  check(lines.length === spec.length, 'one line per factor in score.js', { lines: lines.length, spec: spec.length })
  for (const s of spec) {
    const l = lines.find((x) => x.startsWith(s.name))
    const want = s.max === 1 ? '1 pt' : s.max + ' pts'
    check(!!l && l.includes(s.pillar) && l.endsWith(want), 'factor "' + s.name + '": pillar ' + s.pillar + ', ' + want, l)
  }
  check(Math.abs(spec.reduce((a, s) => a + s.max, 0) - 10) < 1e-9 && /Ten factors, 10 points/.test(text), 'weights sum to 10 and the heading says so')
  check(text.includes(MAIN_AT + '+ with a clear face and eye contact'), 'lead threshold ' + MAIN_AT + ' is quoted')
  check(text.includes(USABLE_AT + '+: use as a supporting photo'), 'supporting threshold ' + USABLE_AT + ' is quoted')
  check(text.includes('under ' + MIN_SIDE + ' px'), 'the ' + MIN_SIDE + ' px rule is quoted')
  // every cap in score.js must appear in the help text. Parse the cap ladder.
  const src = readFileSync(join(ROOT, 'score.js'), 'utf8')
  const ladder = src.slice(src.indexOf('const capWhy'), src.indexOf('const cap = capWhy[0]'))
  const caps = [...ladder.matchAll(/\[(\d+(?:\.\d+)?), '([^']+)'\]/g)].map((m) => ({ value: +m[1], why: m[2] })).filter((c) => c.value < 10)
  const capSentence = text.slice(text.indexOf('Hard problems cap'), text.indexOf('Verdict'))
  console.log('   caps in score.js:', caps.map((c) => c.value + ' ' + c.why).join(' | '))
  console.log('   caps sentence  :', capSentence)
  const mentioned = new Set([...capSentence.matchAll(/\((\d+(?:\.\d+)?)\)/g)].map((m) => +m[1]))
  for (const v of new Set(caps.map((c) => c.value)))
    check(mentioned.has(v), 'the help text lists the cap of ' + v + ' (' + caps.filter((c) => c.value === v).map((c) => c.why).join(' / ') + ')', [...mentioned])
  // the 4 cap exists for explicit/flagged photos: the text should say so
  check(/explicit|private|flag/i.test(capSentence), 'the cap sentence covers explicit / flagged photos (cap 4)', capSentence)
  // the things the text says are "blocked"
  const blockedSentence = text.slice(text.indexOf('A photo of someone else'), text.indexOf('Frontend and backend'))
  console.log('   blocked claim  :', blockedSentence)
  check(!/very small pictures[^.]*blocked/i.test(blockedSentence), 'the text must not call a small picture "blocked" (it is only capped at 5)', blockedSentence)
  check(/128 numbers/.test(text), 'mentions the 128-number descriptor')
  // thresholds stated in the app must be the ones in score.js
  check(IDENTITY.MATCH === 0.45 && IDENTITY.MISMATCH === 0.55, 'identity thresholds are the documented 0.45 / 0.55')
  // two descriptors are stored (2 x 128), so "128 numbers" understates it
  check(!/We keep 128 numbers that describe your face/.test(text), 'the text should say two 128-number prints (256 numbers) are kept, as the README does', text.match(/We keep [^.]*\./)?.[0])
  await p.keyboard.press('Escape')
})

await step('no unmeasured claims: text vs behaviour', async () => {
  await trigger.click()
  const text = (await dlg.innerText()).replace(/\s+/g, ' ')
  check(!/We do not[^.]*moderate/i.test(text), 'the dialog does not claim "we do not moderate" (the app runs an explicit-content screen)')
  check(/explicit/i.test(text), 'the dialog mentions the explicit-content screen that can block a photo', text.slice(0, 80))
  await p.keyboard.press('Escape')
})

await step('dialog on small screens: scroll, reach Close, no overflow', async () => {
  for (const [w, h] of [[320, 568], [360, 640], [390, 844]]) {
    await p.setViewportSize({ width: w, height: h })
    await trigger.click()
    const m = await dlg.evaluate((d) => {
      const r = d.getBoundingClientRect()
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, sh: d.scrollHeight, ch: d.clientHeight, sw: d.scrollWidth, cw: d.clientWidth, vw: innerWidth, vh: innerHeight }
    })
    check(m.left >= 0 && m.right <= m.vw + 0.5, w + 'px: dialog fits horizontally', m)
    check(m.sw <= m.cw + 1, w + 'px: no horizontal scroll inside the dialog', { sw: m.sw, cw: m.cw })
    check(m.top >= 0 && m.bottom <= m.vh + 0.5, w + 'px: dialog fits vertically', m)
    await dlg.evaluate((d) => (d.scrollTop = d.scrollHeight))
    await sleep(100)
    const close = await dlg.getByRole('button', { name: 'Close' }).boundingBox()
    const box = await dlg.boundingBox()
    const visible = close && close.y >= box.y - 1 && close.y + close.height <= box.y + box.height + 1
    check(visible, w + 'px: after scrolling to the end the Close button is still on screen (no Escape key on a phone)', { close, box })
    await p.screenshot({ path: shot('dialog-' + w + '-scrolled') })
    await dlg.evaluate((d) => (d.scrollTop = 0))
    await p.screenshot({ path: shot('dialog-' + w) })
    await p.keyboard.press('Escape')
  }
  await p.setViewportSize({ width: 1280, height: 900 })
})

await step('dialog works on the results page too', async () => {
  await input(p).setInputFiles(f.sample1)
  await resultsReady(p)
  await trigger.click()
  check(await isOpen(), 'opens on the results page')
  await p.keyboard.press('Escape')
  check(!(await isOpen()), 'closes on the results page')
  check((await p.locator('article.active').count()) === 1, 'the report is untouched')
  await p.getByRole('button', { name: /start over/i }).click()
})

const u = unexpected(p, [/Failed to load resource/])
check(u.pageErrors.length === 0, 'no uncaught page errors', u.pageErrors)
check(u.errors.length === 0, 'no unexpected console errors', u.errors)
check(p.log.external.length === 0, 'zero external requests', p.log.external)
await b.close()
finish('dialog')
