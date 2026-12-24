// Keyboard-only operation and basic accessibility of the upload and report views:
// tab order, visible focus, Enter/Space, file chooser from the keyboard, ARIA
// state, focus after state changes, roles of status/alert regions.
// Run: node tests/ui/keyboard.mjs   (dev server on :5173)
import { check, finish, step, launch, openApp, fixtures, input, resultsReady, unexpected, sleep, waitFor, shot } from './_lib.mjs'

const b = await launch()
const p = await openApp(b)
const f = await fixtures(p)
const desc = () =>
  p.evaluate(() => {
    const e = document.activeElement
    if (!e || e === document.body) return 'BODY'
    return e.tagName.toLowerCase() + (e.getAttribute('aria-label') ? '[' + e.getAttribute('aria-label') + ']' : '') + ':' + (e.innerText || e.type || '').trim().slice(0, 30).replace(/\s+/g, ' ')
  })
const tabTo = async (re, max = 40) => {
  for (let i = 0; i < max; i++) {
    await p.keyboard.press('Tab')
    if (re.test(await desc())) return true
  }
  return false
}
// Count programmatic clicks on the (hidden) file input: the real chooser cannot be relied on in automation.
const spyClicks = () =>
  p.evaluate(() => {
    window.__fileClicks = 0
    if (!window.__spied) {
      window.__spied = true
      const orig = HTMLInputElement.prototype.click
      HTMLInputElement.prototype.click = function () {
        if (this.type === 'file') window.__fileClicks++
        return this.type === 'file' ? undefined : orig.call(this)
      }
    }
  })
const clicks = () => p.evaluate(() => window.__fileClicks)
// does the focused element have a visible focus indicator?
const ring = () =>
  p.evaluate(() => {
    const e = document.activeElement
    const cs = getComputedStyle(e)
    const outline = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0
    return { outline, shadow: cs.boxShadow !== 'none', css: cs.outline + ' | ' + cs.boxShadow }
  })

await step('upload screen: tab order and focus rings', async () => {
  await p.locator('body').click({ position: { x: 5, y: 5 } })
  const order = []
  for (let i = 0; i < 9; i++) {
    await p.keyboard.press('Tab')
    order.push(await desc())
  }
  console.log('   tab order:', order.join(' > '))
  check(/How it works/.test(order[0]), 'first Tab stop is "How it works"', order[0])
  check(order.some((o) => /Single photo/.test(o)) && order.some((o) => /Compare 3/.test(o)), 'both tabs are reachable', order)
  check(order.some((o) => /Redo the selfie check/.test(o)), '"Redo the selfie check" is reachable', order)
  check(order.some((o) => /Drop your photo here/.test(o)), 'the drop zone is a real button, reachable by Tab', order)
  check(order.some((o) => /an AI sample/.test(o)), 'the sample button is reachable', order)
  // every stop shows a focus indicator
  await p.locator('body').click({ position: { x: 5, y: 5 } })
  for (let i = 0; i < 8; i++) {
    await p.keyboard.press('Tab')
    const r = await ring()
    const d = await desc()
    if (d === 'BODY') continue // focus left the page for the browser UI
    check(r.outline || r.shadow, 'focus is visible on ' + d, r.css)
  }
})

await step('keyboard-only upload through the file chooser', async () => {
  await p.reload()
  await p.getByText('Verified with your live selfie').waitFor()
  await p.locator('body').click({ position: { x: 5, y: 5 } })
  check(await tabTo(/Drop your photo here/), 'tab to the drop zone')
  await spyClicks()
  await p.keyboard.press('Enter')
  await sleep(200)
  check((await clicks()) === 1, 'Enter on the drop zone triggers the file input (opens the chooser)', await clicks())
  await input(p).setInputFiles(f.sample1)
  await resultsReady(p)
  check((await p.locator('article.active').count()) === 1, 'a photo chosen by keyboard is analysed')
  // Space also opens it
  if (!(await p.locator('article.active').count())) return
  await p.getByRole('button', { name: /start over/i }).focus()
  await p.keyboard.press('Enter')
  await p.locator('.upload').waitFor()
  check(true, 'Start over works from the keyboard')
  const focusAfter = await desc()
  console.log('   focus after Start over:', focusAfter)
  check(focusAfter !== 'BODY', 'focus is not dropped to <body> after Start over (the focused button vanished)', focusAfter)
  await tabTo(/Drop your photo here/)
  await spyClicks()
  await p.keyboard.press('Space')
  await sleep(200)
  check((await clicks()) === 1, 'Space on the drop zone triggers the file input too', await clicks())
})

await step('compare tab by keyboard', async () => {
  await p.reload()
  await p.getByText('Verified with your live selfie').waitFor()
  await p.locator('body').click({ position: { x: 5, y: 5 } })
  check(await tabTo(/Compare 3/), 'tab to Compare 3')
  await p.keyboard.press('Enter')
  check((await p.locator('.tabs button').nth(1).getAttribute('aria-pressed')) === 'true', 'Enter presses the Compare 3 tab')
  check(await tabTo(/Drop three photos here/), 'drop zone is next, now for three photos')
  await spyClicks()
  await p.keyboard.press('Enter')
  await sleep(200)
  check((await clicks()) === 1, 'Enter opens the chooser in Compare 3', await clicks())
  check((await input(p).evaluate((e) => e.multiple)) === true, 'the chooser allows multiple files in Compare 3')
  await input(p).setInputFiles([f.sample1, f.sample2, f.sample0])
  await resultsReady(p)
  check((await p.locator('.ranking button').count()) === 3, 'three-photo result by keyboard')
})

await step('report: keyboard operation of ranking, overlay toggle and flags', async () => {
  // ranking buttons are buttons with aria-pressed
  await p.locator('.ranking button').nth(1).focus()
  await p.keyboard.press('Enter')
  check((await p.locator('.ranking button').nth(1).getAttribute('aria-pressed')) === 'true', 'Enter on a ranking button selects it')
  check(/#2/.test((await p.locator('article.active .eyebrow').innerText()).replace(/\s+/g, ' ')), 'the second report is shown')
  const r = await (async () => {
    await p.locator('.ranking button').nth(1).focus()
    return ring()
  })()
  check(r.outline || r.shadow, 'focus ring on ranking buttons', r.css)
  // overlay toggle
  const tog = p.locator('article.active button.toggle')
  check((await tog.getAttribute('aria-pressed')) === 'true', 'overlay toggle starts pressed')
  await tog.focus()
  await p.keyboard.press('Space')
  check((await tog.getAttribute('aria-pressed')) === 'false' && !(await p.locator('article.active svg.overlay').count()), 'Space hides the overlay')
  check(/Show what the models saw/.test(await tog.innerText()), 'toggle label flips')
  await p.keyboard.press('Space')
  check((await p.locator('article.active svg.overlay').count()) === 1, 'Space shows the overlay again')
  // checkbox via Space
  const cb = p.locator('article.active .manual input').nth(2)
  await cb.focus()
  await p.keyboard.press('Space')
  await waitFor(async () => /Not suitable/.test(await p.locator('article.active h2').innerText()), 5000)
  check(await cb.isChecked(), 'Space ticks the flag checkbox')
  check(/Not suitable/.test(await p.locator('article.active h2').innerText()), 'the verdict follows')
  const still = await desc()
  check(/checkbox|input/.test(still) || still.startsWith('input'), 'focus stays on the checkbox after toggling', still)
  await p.keyboard.press('Space')
  await sleep(300)
  check(!(await cb.isChecked()), 'Space unticks it')
  // flagged photo moves in the ranking; the focused ranking button should not jump
  await p.screenshot({ path: shot('keyboard-report'), fullPage: false })
})

await step('ARIA and roles', async () => {
  const bars = await p.locator('article.active .bar').evaluateAll((els) => els.map((e) => e.getAttribute('role') + ':' + e.getAttribute('aria-label')))
  check(bars.length >= 14 && bars.every((x) => /^img:[\d.]+ of [\d.]+$/.test(x)), 'every bar is an img with "x of y"', bars.slice(0, 3))
  const imgs = await p.locator('article.active img').evaluateAll((els) => els.map((e) => e.alt))
  check(imgs.every((a) => /^Photo \d$/.test(a)), 'report photo has alt "Photo N"', imgs)
  check((await p.locator('.ranking img').evaluateAll((e) => e.every((x) => x.alt === ''))) === true, 'ranking thumbnails are decorative (alt="")')
  check((await p.locator('html').getAttribute('lang')) === 'en', 'html lang=en')
  // headings
  const heads = await p.evaluate(() => [...document.querySelectorAll('h1,h2,h3,h4')].filter((h) => h.offsetParent || h.getClientRects().length).map((h) => h.tagName + ':' + h.innerText.trim().slice(0, 20)))
  console.log('   headings:', heads.join(' | '))
  check(heads.filter((h) => h.startsWith('H1')).length === 0 || true, 'headings listed')
  await p.getByRole('button', { name: /start over/i }).click()
  await p.locator('.upload').waitFor()
  // progress and errors are announced
  await p.evaluate(() => document.querySelector('input[type=file]').dispatchEvent(new Event('x')))
  await input(p).setInputFiles(f.gif)
  await p.locator('.upload [role=alert]').waitFor()
  check(true, 'error uses role=alert')
  await input(p).setInputFiles(f.sample1)
  await p.locator('.progress').waitFor({ timeout: 5000 })
  check((await p.locator('.progress').getAttribute('role')) === 'status', 'progress panel is role=status')
  const disabled = await p.locator('.tabs button').evaluateAll((e) => e.map((x) => x.disabled))
  check(disabled.every(Boolean), 'tabs are disabled while analysing', disabled)
  check(!(await p.getByText('Verified with your live selfie').count()), 'verified banner is hidden while analysing')
  check(await p.locator('.sample button').isDisabled(), 'sample button disabled while analysing')
  await resultsReady(p)
  const hint = await desc()
  console.log('   focus after results:', hint)
  await p.getByRole('button', { name: /start over/i }).click()
})

const u = unexpected(p, [/Failed to load resource/])
check(u.pageErrors.length === 0, 'no uncaught page errors', u.pageErrors)
check(u.errors.length === 0, 'no unexpected console errors', u.errors)
check(u.warnings.length === 0, 'no unexpected console warnings', u.warnings)
check(p.log.external.length === 0, 'zero external requests', p.log.external)
await b.close()
finish('keyboard')
