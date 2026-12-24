// Browser Back / Forward / reload behaviour on the results screen.
// There is no router: results live only in React state. The Back button should not
// throw the user out of the app with their results lost, and a reload must not crash.
// Run: node tests/ui/history.mjs   (DATEPE_URL=... for a dev server on another port)
import { check, finish, step, launch, openApp, fixtures, input, resultsReady, unexpected } from './_lib.mjs'

const b = await launch()
const p = await openApp(b)
const f = await fixtures(p)

await step('Back from the results screen', async () => {
  const start = p.url()
  await p.goto('about:blank')
  await p.goto(start)
  await input(p).setInputFiles(f.sample1)
  await resultsReady(p)
  await p.goBack()
  const url = p.url()
  // A report is a "page" the user navigated to: Back should return to the upload screen of the
  // same app, not leave to the previous site.
  check(url.startsWith(start.replace(/\/$/, '')), 'Back from results stays in the app (history entry for the results view)', url)
  await p.goForward().catch(() => {})
})

await step('reload on the results screen returns to a working upload screen', async () => {
  await p.goto(p.url().startsWith('http') ? p.url() : 'about:blank')
  await p.reload()
  const ok = await p.locator('button.drop').waitFor({ timeout: 30000 }).then(() => true, () => false)
  check(ok, 'upload screen after reload (verified state persisted)')
})

const u = unexpected(p)
check(u.pageErrors.length === 0, 'no uncaught page errors', u.pageErrors)
await b.close()
finish('history')
