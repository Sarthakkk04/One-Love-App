import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { preview } from 'vite'
import { createServer } from './server.mjs'
const api = createServer()
await new Promise((r) => api.listen(8787, '127.0.0.1', r))

const app = await preview({
  preview: { host: '127.0.0.1', port: 4173, strictPort: true },
})
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const p = await browser.newPage()
  p.setDefaultTimeout(40000)
  const external = []
  p.on('request', (req) => {
    if (
      !req.url().startsWith('http://127.0.0.1:4173/') &&
      !req.url().startsWith('blob:') &&
      !req.url().startsWith('data:')
    )
      external.push(req.url())
  })
  await p.goto('http://127.0.0.1:4173/')
  const input = p.locator('input[type=file]')
  await input.setInputFiles({
    name: 'broken.png',
    mimeType: 'image/png',
    buffer: Buffer.from('broken'),
  })
  await p.getByRole('alert').waitFor()
  // not verified yet: the selfie card shows and a photo is refused
  await p.getByText('Verify it’s you, once').waitFor()
  await input.setInputFiles('public/sample1.jpg')
  await p.getByText('Verify with a live selfie first').waitFor()
  // stand in for a completed live-selfie check (a script cannot pass random
  // liveness prompts); fixtures/selfie.json comes from fixture.mjs
  await p.evaluate(
    (s) =>
      localStorage.setItem(
        'datepe.identity.v2',
        JSON.stringify({ descriptors: JSON.parse(s).descriptors }),
      ),
    readFileSync('fixtures/selfie.json', 'utf8'),
  )
  await p.reload()
  await p.getByText('Verified with your live selfie').waitFor()
  await input.setInputFiles('public/sample1.jpg')
  await p.locator('article.active').waitFor()
  await p.getByText('Matches your selfie').first().waitFor()
  await p.getByText('Scored by the DatePe scoring API').first().waitFor()
  await p.getByText('Explicit, private or missing consent').click()
  await p.getByText('Not suitable. Choose another photo.').first().waitFor()
  await p.getByText('Start over').click()
  await p.setViewportSize({ width: 360, height: 780 })
  await p.getByText('Compare 3').click()
  await input.setInputFiles('public/sample1.jpg')
  await p.getByRole('alert').waitFor()
  await input.setInputFiles([
    'public/sample1.jpg',
    'public/sample2.jpg',
    'public/sample0.jpg',
  ])
  await p.locator('article.active').waitFor()
  assert.deepEqual(await p.locator('.ranking small:not(.role)').allTextContents(), [
    '#1 · Photo 3',
    '#2 · Photo 1',
    '#3 · Photo 2',
  ])
  await p.locator('article.active label').last().click()
  assert.equal(
    await p.locator('.ranking small:not(.role)').last().innerText(),
    'Flagged · Photo 3',
  )
  assert.ok(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  )
  // the same file twice is caught as a duplicate
  await p.getByText('Start over').click()
  await p.getByText('Compare 3').click()
  await input.setInputFiles(['public/sample1.jpg', 'public/sample1.jpg', 'public/sample0.jpg'])
  await p.locator('article.active').waitFor()
  assert.ok((await p.locator('.integrity.review').count()) >= 1)
  assert.deepEqual(external, [])
  console.log('Production smoke checks passed')
} finally {
  await browser.close()
  app.httpServer.close()
  api.close()
}





