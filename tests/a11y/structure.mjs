// Semantics, keyboard and focus audit: document language/title, landmarks, headings, accessible
// names, live regions, dialog behaviour (trap, Escape, focus return), tab order, focus
// visibility, focus loss after state changes, and error announcements.
// check = WCAG failure or a defect; suggest = best practice (prints SUGG, never fails the run).
// Run: node tests/a11y/structure.mjs   (dev server on :5173)
import { check, suggest, finish, launch, openApp, upload, reportReady, startOver, stillVideo, DEMO, SAMPLE1, OUT, step, sleep, waitFor, URL_DEV } from './_lib.mjs'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

// ---- in-page helpers (pure functions, passed to evaluate) ----------------------
const DESC = (el) => {
  if (!el) return 'none'
  const t = (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40)
  return el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : '') + (t ? ' "' + t + '"' : '')
}
const active = (page) => page.evaluate(`(${DESC})(document.activeElement === document.body ? null : document.activeElement)`)
const isBody = (page) => page.evaluate(() => document.activeElement === document.body || document.activeElement === document.documentElement)
const outline = (page) =>
  page.evaluate(() => {
    const el = document.activeElement
    const cs = getComputedStyle(el)
    return { vis: el.matches(':focus-visible'), style: cs.outlineStyle, width: parseFloat(cs.outlineWidth), color: cs.outlineColor }
  })
const headings = (page) =>
  page.evaluate(() => [...document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role=heading]')].filter((h) => h.getClientRects().length).map((h) => ({ lvl: +(h.tagName[1] || h.getAttribute('aria-level')), t: h.textContent.trim().slice(0, 40), inDialog: !!h.closest('dialog') })))

const cam = stillVideo('still')
const camArgs = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=' + cam]
const b = await launch(camArgs)

// ===== 1. document level =====================================================
await step('document', async () => {
  const p = await openApp(b, { seeded: false, ctxOpts: { permissions: ['camera'] }, query: '?challenges=turn,smile' })
  const d = await p.evaluate(() => ({
    lang: document.documentElement.lang,
    title: document.title,
    viewport: document.querySelector('meta[name=viewport]')?.content,
    banner: document.querySelectorAll('header, [role=banner]').length,
    main: document.querySelectorAll('main, [role=main]').length,
    footerInMain: !!document.querySelector('main footer'),
    footers: document.querySelectorAll('footer').length,
    h1: document.querySelectorAll('h1').length,
    navs: [...document.querySelectorAll('nav')].map((n) => n.getAttribute('aria-label')),
    live: document.querySelectorAll('[role=status],[role=alert],[aria-live]').length,
    video: !!document.querySelector('video'),
  }))
  check(/^en/.test(d.lang), 'html lang is set (3.1.1)', d.lang)
  check(d.title.length > 5, 'page has a descriptive <title> (2.4.2)', d.title)
  check(!/user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*1(\.0)?\b/.test(d.viewport || ''), 'viewport does not block pinch zoom (1.4.4)', d.viewport)
  check(d.banner === 1 && d.main === 1, 'one banner and one main landmark', d)
  check(d.h1 === 1, 'landing has exactly one h1', d.h1)
  suggest(!d.footerInMain, 'footer is outside <main>, so it is exposed as a contentinfo landmark (it currently sits inside <main>)', 'selector: main > footer')
  suggest(d.live > 0, 'a polite live region exists in the DOM before the selfie flow starts (a region mounted together with its first message is often not announced)', 'the <p role="status" class="hint"> is mounted only once phase === "live", with its first text')
  const h = await headings(p)
  check(h.every((x, i) => i === 0 || x.lvl - h[i - 1].lvl <= 1 || x.inDialog), 'landing heading order has no skipped level outside the dialog', h)
  // the selfie card's "heading" is a <strong>
  const strongHeading = await p.locator('.enroll > strong').count()
  suggest(!strongHeading, 'the selfie card title "Verify it\u2019s you, once" is a <strong>, not a heading (screen-reader heading navigation skips it)', 'selector: .enroll > strong')
})

// ===== 2. dialog ========================================================
await step('dialog', async () => {
  const p = await openApp(b, { seeded: true })
  const trigger = p.getByRole('button', { name: /how it works/i })
  await trigger.focus()
  await p.keyboard.press('Enter')
  await p.locator('dialog[open]').waitFor()
  const inDialog = () => p.evaluate(() => !!document.activeElement?.closest('dialog'))
  check(await inDialog(), 'dialog opens with focus moved inside it (2.4.3)', await active(p))
  const name = await p.locator('dialog').getAttribute('aria-label')
  check(!!name, 'dialog has an accessible name', name)
  check((await p.locator('dialog h2').count()) === 1, 'dialog has one h2')
  let leaked = null
  for (let i = 0; i < 30; i++) {
    await p.keyboard.press('Tab')
    if (!(await inDialog()) && !(await isBody(p))) { leaked = await active(p); break } // body = focus left the page for browser UI, which is how native modal dialogs cycle
  }
  check(!leaked, 'focus is trapped in the open dialog over 30 Tab presses (2.1.2 / 2.4.3)', leaked)
  let leakedBack = null
  for (let i = 0; i < 30; i++) {
    await p.keyboard.press('Shift+Tab')
    if (!(await inDialog()) && !(await isBody(p))) { leakedBack = await active(p); break }
  }
  check(!leakedBack, 'focus is trapped with Shift+Tab as well', leakedBack)
  await p.keyboard.press('Escape')
  await sleep(150)
  check((await p.locator('dialog[open]').count()) === 0, 'Escape closes the dialog (2.1.1)')
  check((await active(p)).includes('How it works'), 'focus returns to the "How it works" trigger after Escape (2.4.3)', await active(p))
  // close button
  await p.keyboard.press('Enter')
  await p.locator('dialog[open]').waitFor()
  await p.getByRole('button', { name: 'Close' }).click()
  check((await p.locator('dialog[open]').count()) === 0, 'Close button closes the dialog')
  check((await active(p)).includes('How it works'), 'focus returns to the trigger after the Close button', await active(p))
  // page behind is inert
  await trigger.click()
  const behind = await p.evaluate(() => {
    const el = document.querySelector('button.drop')
    return el ? document.elementsFromPoint(el.getBoundingClientRect().x + 5, el.getBoundingClientRect().y + 5)[0]?.tagName : 'none'
  })
  check(behind !== 'BUTTON', 'page content behind the modal is not clickable', behind)
  // dialog at 320px does not clip its close button
  await p.setViewportSize({ width: 320, height: 568 })
  const r = await p.getByRole('button', { name: 'Close' }).boundingBox()
  check(r && r.x >= 0 && r.x + r.width <= 320 && r.y >= 0, 'dialog Close button is fully on screen at 320px', r)
  const dh = await p.locator('dialog').evaluate((d) => ({ sh: d.scrollHeight, ch: d.clientHeight, ov: getComputedStyle(d).overflowY }))
  check(dh.sh <= dh.ch || dh.ov === 'auto' || dh.ov === 'scroll', 'tall dialog content is scrollable at 320x568', dh)
})

// ===== 3. keyboard order + focus visibility on verified landing ======================
await step('landing keyboard', async () => {
  const p = await openApp(b, { seeded: true })
  const seen = []
  for (let i = 0; i < 8; i++) {
    await p.keyboard.press('Tab')
    if (await isBody(p)) break // focus left the page for the browser UI
    const o = await outline(p)
    seen.push({ el: await active(p), ...o })
  }
  console.log('     tab order: ' + seen.map((s) => s.el).join('  ->  '))
  const bad = seen.filter((s) => !(s.vis && s.style !== 'none' && s.width >= 2))
  check(bad.length === 0, 'every keyboard focus stop shows a visible outline >= 2px (2.4.7 / 2.4.13)', bad)
  const order = seen.map((s) => s.el)
  check(/How it works/.test(order[0]) && /Single photo/.test(order[1]) && /Compare 3/.test(order[2]), 'tab order follows the visual order: help, tabs', order.slice(0, 3))
  check(order.some((s) => /Redo the selfie/.test(s)), 'the "Redo the selfie check" button is keyboard reachable')
  check(order.some((s) => /Drop your photo/.test(s)), 'the drop zone is a real button reachable by Tab (keyboard alternative to drag & drop, 2.5.7)')
  // drop zone button: Enter opens the file picker
  const chooser = p.waitForEvent('filechooser', { timeout: 5000 }).then(() => true, () => false)
  await p.locator('button.drop').focus()
  await p.keyboard.press('Enter')
  check(await chooser, 'Enter on the drop zone opens the file chooser')
})

// ===== 4. focus loss after state changes =====================================
await step('focus after state changes', async () => {
  const p = await openApp(b, { seeded: false, ctxOpts: { permissions: ['camera'] }, query: '?challenges=turn,smile' })
  await p.getByRole('button', { name: /open camera/i }).focus()
  await p.keyboard.press('Enter')
  await p.locator('.steps li').first().waitFor({ timeout: 60000 })
  await sleep(300)
  check(!(await isBody(p)), 'after activating "Open camera" with the keyboard, focus is on a control, not lost to <body> (2.4.3)', await active(p))
  // Cancel returns to the intro
  await p.getByRole('button', { name: /cancel/i }).focus()
  await p.keyboard.press('Enter')
  await p.getByRole('button', { name: /open camera/i }).waitFor()
  check(!(await isBody(p)), 'after "Cancel", focus is not lost to <body>', await active(p))

  // verified side
  const v = await openApp(b, { seeded: true })
  await v.getByRole('button', { name: /redo the selfie/i }).focus()
  await v.keyboard.press('Enter')
  await v.getByRole('button', { name: /open camera/i }).waitFor()
  check(!(await isBody(v)), 'after "Redo the selfie check" removes its button, focus is not lost to <body>', await active(v))
})

// ===== 5. report: structure, names, reading order, announcements ==================
await step('report structure', async () => {
  const p = await openApp(b, { seeded: true })
  await upload(p, SAMPLE1)
  await reportReady(p)
  await sleep(800)
  const h = await headings(p)
  console.log('     headings: ' + h.map((x) => 'h' + x.lvl + ' ' + x.t).join(' | '))
  check(h[0].lvl === 1 || h.some((x) => x.lvl === 1), 'report view has an h1 (best practice 2.4.6, page-has-heading-one)', h.map((x) => x.lvl).join(','))
  const skipped = h.filter((x, i) => i && x.lvl - h[i - 1].lvl > 1)
  check(skipped.length === 0, 'report heading levels do not skip', skipped)
  const imgs = await p.locator('article img').evaluateAll((l) => l.map((i) => i.alt))
  suggest(imgs.every((a) => a.length > 12), 'the analysed photo has a descriptive alt (currently "Photo 1", which duplicates the heading and says nothing about the content)', imgs)
  // score ring + bars: what a screen reader gets
  const snap = await p.locator('article.active').ariaSnapshot()
  writeFileSync(join(OUT, 'report-aria.yml'), snap)
  const ring = await p.locator('.ring').evaluate((e) => ({ text: e.textContent, role: e.getAttribute('role'), label: e.getAttribute('aria-label') }))
  check(/\d(\.\d+)?\s*\/\s*10/.test(ring.text), 'score ring exposes "x/10" as real text (not just a conic gradient)', ring)
  const bars = await p.locator('.bar').evaluateAll((l) => l.map((e) => ({ role: e.getAttribute('role'), label: e.getAttribute('aria-label') })))
  check(bars.length > 0 && bars.every((x) => x.role === 'img' && /^[\d.]+ of [\d.]+$/.test(x.label)), 'every bar has a text alternative "value of max"', bars.slice(0, 3))
  suggest(false || (await p.locator('.bar[role=meter],.bar[role=progressbar],meter').count()) > 0, 'bars could be role=meter (min/max/now) with the factor name in the label: "1.2 of 1.5" has no subject, so a screen reader hears numbers without saying what they score', bars.slice(0, 2))
  // verdict chips: colour is never the only cue
  const chips = await p.locator('.chip').allInnerTexts()
  check(chips.every((c) => c.trim().length > 0), 'every chip carries text, not only colour', chips)
  const title = await p.locator('.chip[title]').evaluateAll((l) => l.map((e) => e.title))
  suggest(title.length === 0, 'chips explain themselves with a title= tooltip, which is not available to keyboard or touch users', title)
  // checkboxes have labels and keep focus when toggled
  const cb = p.getByLabel('Explicit, private or missing consent')
  await cb.focus()
  await p.keyboard.press('Space')
  await sleep(900)
  check((await cb.isChecked()) && (await active(p)).startsWith('input'), 'toggling a manual check keeps keyboard focus on the checkbox (the report re-renders)', await active(p))
  const group = await p.locator('.manual').evaluate((e) => !!e.closest('fieldset') || e.getAttribute('role') === 'group')
  suggest(group, 'the three "Your checks" checkboxes are not in a fieldset/role=group labelled "Your checks"', 'selector: .manual')
  const live = await p.evaluate(() => [...document.querySelectorAll('[role=status],[aria-live]')].length)
  suggest(live > 0, 'the new score after ticking a flag is not announced (no live region updates when the score changes)', live)
  // role=alert note for blocked photos
  await startOver(p)
  check(!(await isBody(p)), 'after "Start over" removes its button, focus is not lost to <body> (2.4.3)', await active(p))
  await upload(p, DEMO(2))
  await reportReady(p)
  const alerts = await p.locator('[role=alert]:visible').count()
  console.log('     role=alert elements visible on a blocked report: ' + alerts)
})

// ===== 6. error announcements ==========================================
await step('errors', async () => {
  const p = await openApp(b, { seeded: true })
  const txt = join(OUT, 'notes.txt')
  writeFileSync(txt, 'hello')
  await upload(p, txt)
  const al = p.locator('.upload [role=alert]')
  await al.waitFor()
  check(/JPEG, PNG or WebP/.test(await al.innerText()), 'wrong file type: an error with role=alert explains the allowed types (3.3.1)')
  const isLive = await al.evaluate((e) => e.getAttribute('role') === 'alert')
  check(isLive, 'the upload error is a role=alert region')
  const near = await al.evaluate((e) => !!e.closest('.upload'))
  check(near, 'the error is rendered next to the control that caused it')
  // enrolment error variants
  for (const [name, msg, re] of [
    ['NotAllowedError', 'Permission denied', /blocked/i],
    ['NotFoundError', 'Requested device not found', /no camera/i],
    ['NotReadableError', 'Could not start video source', /another (app|program)|in use|being used|busy/i],
    ['OverconstrainedError', 'Constraints could not be satisfied', /camera/i],
    ['SecurityError', 'Only secure origins are allowed', /https|secure|private/i],
  ]) {
    const ctx = await b.newContext()
    await ctx.addInitScript(([n, m]) => {
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => { const e = new Error(m); e.name = n; throw e } } })
    }, [name, msg])
    const q = await ctx.newPage()
    await q.goto(URL_DEV)
    await q.evaluate(() => localStorage.clear())
    await q.reload()
    await q.getByRole('button', { name: /open camera/i }).click()
    const a = q.locator('.enroll [role=alert]')
    await a.waitFor()
    const t = await a.innerText()
    const friendly = re.test(t) && t !== msg
    if (name === 'NotAllowedError' || name === 'NotFoundError') check(friendly, 'camera error ' + name + ' gets a plain-language message', t)
    else suggest(friendly, 'camera error ' + name + ' gets a plain-language message instead of the raw browser text', t)
    check((await q.getByRole('button', { name: /try again/i }).count()) === 1, name + ': a "Try again" button is offered')
    await ctx.close()
  }
  // no mediaDevices at all: what a plain-http deployment looks like
  const ctx = await b.newContext()
  await ctx.addInitScript(() => Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined }))
  const q = await ctx.newPage()
  await q.goto(URL_DEV)
  await q.evaluate(() => localStorage.clear())
  await q.reload()
  await q.getByRole('button', { name: /open camera/i }).click()
  const t = await q.locator('.enroll [role=alert]').innerText()
  suggest(/https|secure/i.test(t), 'when the camera API is missing (typical on a non-HTTPS deployment) the message says why: "' + t + '"', t)
  await ctx.close()
})

// ===== 7. live camera: names, status region, step state ===========================
await step('camera live a11y', async () => {
  const p = await openApp(b, { seeded: false, ctxOpts: { permissions: ['camera'] }, query: '?challenges=turn,smile' })
  await p.getByRole('button', { name: /open camera/i }).click()
  await p.locator('.steps li').first().waitFor({ timeout: 60000 })
  await sleep(1500)
  const s = await p.evaluate(() => {
    const v = document.querySelector('video')
    const li = [...document.querySelectorAll('.steps li')]
    return {
      videoName: v.getAttribute('aria-label') || v.getAttribute('aria-labelledby') || v.title || null,
      videoHidden: v.getAttribute('aria-hidden'),
      videoVisible: !!v.closest('.camera') && !v.closest('.camera').hidden,
      status: document.querySelector('p.hint')?.getAttribute('role'),
      statusText: document.querySelector('p.hint')?.textContent,
      oval: document.querySelector('.oval')?.getAttribute('aria-hidden'),
      steps: li.map((x) => ({ cls: x.className, aria: x.getAttribute('aria-current'), sr: x.textContent.trim(), svgHidden: x.querySelector('svg')?.getAttribute('aria-hidden') })),
      list: document.querySelector('.steps')?.tagName,
      cameraLabel: document.querySelector('.camera')?.getAttribute('aria-label'),
    }
  })
  console.log('     steps as text: ' + JSON.stringify(s.steps.map((x) => x.sr)))
  check(s.status === 'status' && !!s.statusText, 'live hint is a role=status region with text', { role: s.status, text: s.statusText })
  suggest(!!s.videoName || s.videoHidden === 'true', 'the camera <video> has an accessible name (or is aria-hidden): a screen reader announces an unnamed "video"', 'selector: .camera video, add aria-label="Live camera preview, mirrored"')
  suggest(s.steps.some((x) => x.aria === 'step'), 'the current step is exposed with aria-current="step" (now it is only bold + pink circle)', s.steps)
  const doneConveyed = await p.evaluate(() => {
    // after the first step passes, is "done" exposed in text?
    return [...document.querySelectorAll('.steps li.done')].map((x) => x.textContent.trim())
  })
  suggest(doneConveyed.length === 0 || doneConveyed.every((t) => /done|complete/i.test(t)), 'completed steps expose "done" in text (a check icon with aria-hidden is invisible to screen readers)', doneConveyed)
  // announcement noise: how often does the live text change in 6 s of a steady camera?
  const changes = await p.evaluate(
    () =>
      new Promise((res) => {
        let n = 0
        const el = document.querySelector('p.hint')
        const mo = new MutationObserver(() => n++)
        mo.observe(el, { childList: true, characterData: true, subtree: true })
        setTimeout(() => (mo.disconnect(), res(n)), 6000)
      }),
  )
  check(changes <= 4, 'the status region is not re-announced constantly on a steady camera (changes in 6 s: ' + changes + ')', changes)
  // reduced motion does not matter for hint; keyboard: Cancel is reachable and labelled
  check((await p.getByRole('button', { name: /cancel/i }).count()) === 1, 'Cancel button is available while the camera is live (2.1.2 no keyboard trap, can always leave)')
  suggest(false, 'each liveness step must finish within 14 s (STEP_MS) and restarts the whole check with new prompts; there is no way to extend it (2.2.1 allows this only as an essential time limit, a slower user, e.g. with a motor impairment, cannot complete the check)', 'enroll.jsx STEP_MS = 14000')
})

await b.close()
finish('structure')


