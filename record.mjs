import { resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import ffmpeg from '@ffmpeg-installer/ffmpeg'
import { mkdirSync, copyFileSync } from 'node:fs'
mkdirSync('submission', { recursive: true })
process.env.PLAYWRIGHT_BROWSERS_PATH = resolve('.recording')
mkdirSync('.recording/ffmpeg-1013', { recursive: true })
copyFileSync(ffmpeg.path, '.recording/ffmpeg-1013/ffmpeg-win64.exe')
const { chromium } = await import('playwright')
const browser = await chromium.launch({ channel: 'chrome' })
const size = { width: 1280, height: 1040 }
try {
  const p = await browser.newPage({
    viewport: size,
    recordVideo: { dir: '.recording', size },
  })
  p.setDefaultTimeout(25000)
  p.on('pageerror', (e) => console.log(e))
  await p.goto('http://127.0.0.1:5173/')
  await p.locator('.drop').waitFor()
  await p.evaluate(() => {
    const marker = document.createElement('div')
    marker.className = 'marker'
    marker.style.cssText =
      'position:fixed;pointer-events:none;z-index:1000;width:18px;height:18px;border-radius:100%;background:#cd255a99;border:3px solid white;box-shadow:0 0 0 5px #cd255a33;transform:translate(-50%,-50%);left:-50px'
    document.body.append(marker)
    addEventListener('mousemove', (e) => {
      marker.style.left = e.clientX + 'px'
      marker.style.top = e.clientY + 'px'
    })
    const tag = document.createElement('div')
    tag.className = 'marker'
    tag.style.cssText =
      'position:fixed;bottom:20px;left:20px;border-radius:24px;padding:9px 15px;background:#351829;color:white;font-size:14px'
    tag.textContent = 'Demo • AI-generated photos • React frontend + Node scoring API'
    document.body.append(tag)
  })
  const pause = (t) => p.waitForTimeout(t)
  async function point(selector) {
    const { x, y, width, height } = await p.locator(selector).boundingBox()
    await p.mouse.move(x + width / 2, y + height / 2, { steps: 24 })
    await pause(500)
  }
  async function upload(ids) {
    await point('.primary')
    const chooser = p.waitForEvent('filechooser')
    await p.locator('.primary').click({ force: true })
    await (await chooser).setFiles(ids.map((i) => 'public/sample' + i + '.jpg'))
    await p.locator('article.active').waitFor()
    await p.mouse.move(1130, 540, { steps: 15 })
  }
  const scroll = async (to, ms = 1400) => {
    await p.evaluate(
      (y) => window.scrollTo({ top: y, behavior: 'smooth' }),
      to,
    )
    await pause(ms)
  }
  await pause(1500)
  // How it works: the fairness and scoring story, shown briefly
  await point('header > button')
  await p.locator('header > button').click()
  await pause(3200)
  await p.locator('dialog button').first().click()
  await pause(500)
  // 1. Single photo
  await upload([1])
  await pause(2500)
  await scroll(520, 2600)
  await scroll(980, 3400)
  await scroll(1500, 3600)
  await scroll(0, 900)
  await point('.toggle')
  await p.locator('.toggle').click()
  await pause(1300)
  await p.locator('.toggle').click()
  await pause(700)
  await point('nav button:first-child')
  await p.getByText('Start over').click()
  // 2. Bonus: three photos
  await point('.tabs button:last-child')
  await p.getByText('Compare 3').click()
  await pause(600)
  await upload([1, 2, 0])
  await pause(1200)
  await scroll(250, 4200)
  await scroll(520, 4200)
  for (const n of [2, 3, 1]) {
    await scroll(0, 500)
    const selector = '.ranking button:nth-child(' + n + ')'
    await point(selector)
    await p.locator(selector).click()
    await p.mouse.move(1120, 590, { steps: 12 })
    await scroll(1000, n === 1 ? 2200 : 3200)
  }  const video = p.video()
  await p.close()
  execFileSync(ffmpeg.path, [
    '-loglevel',
    'error',
    '-y',
    '-i',
    await video.path(),
    '-pix_fmt',
    'yuv420p',
    '-c:v',
    'libx264',
    '-crf',
    '17',
    '-movflags',
    '+faststart',
    'submission/Demo.mp4',
  ])
  const report = await browser.newPage({ viewport: size })
  await report.goto('http://127.0.0.1:5173/')
  for (const name of ['Single', 'Comparison']) {
    if (name === 'Comparison') await report.getByText('Compare 3').click()
    await report.locator('.sample button').click()
    await report.locator('article.active').waitFor()
    await report.evaluate(() => document.fonts.ready)
    await report.pdf({
      path: 'submission/' + name + '.pdf',
      preferCSSPageSize: true,
      printBackground: true,
    })
    await report.getByText('Start over').click()
  }
} finally {
  await browser.close()
}




