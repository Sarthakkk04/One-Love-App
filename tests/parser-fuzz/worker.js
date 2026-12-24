// Runs one parser call in a worker thread so a hang cannot freeze the test run.
import { parentPort, workerData } from 'node:worker_threads'
import { load } from './extract.js'

const { fn, bytes, type, w, h } = workerData
const api = load()
const t0 = performance.now()
try {
  let result
  if (fn === 'panelsOf') result = api.panelsOf(bytes, w, h)
  else result = await api[fn](new Blob([bytes], { type: type || '' }))
  parentPort.postMessage({ ok: true, result, ms: performance.now() - t0 })
} catch (e) {
  parentPort.postMessage({ ok: false, error: String(e), ms: performance.now() - t0 })
}
