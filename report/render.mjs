import { chromium } from 'playwright'
import { resolve } from 'node:path'
const b = await chromium.launch({ channel: 'chrome' })
const p = await b.newPage()
await p.goto('file:///' + resolve('report/Final-Report.html').replace(/\\/g, '/'))
await p.pdf({ path: 'submission/Final-Report.pdf', preferCSSPageSize: true, printBackground: true, displayHeaderFooter: true, footerTemplate: '<div style="font-size:8px;width:100%;text-align:center;color:#888">DatePe Profile Photo Analyzer · Final report · <span class="pageNumber"></span>/<span class="totalPages"></span></div>', headerTemplate: '<span></span>', margin: { top: '16mm', bottom: '18mm', left: '15mm', right: '15mm' } })
await b.close()
