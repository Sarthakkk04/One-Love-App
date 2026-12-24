// Runs a parser in a worker thread with a hard timeout. A parser that never
// returns shows up as { hang: true } instead of freezing the test process.
import { Worker } from 'node:worker_threads'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const workerFile = join(dirname(fileURLToPath(import.meta.url)), 'worker.js')

export function run(fn, bytes, { type = '', w = 0, h = 0, timeout = 4000 } = {}) {
  return new Promise((resolve) => {
    const worker = new Worker(workerFile, {
      workerData: { fn, bytes: new Uint8Array(bytes), type, w, h },
    })
    let done = false
    const finish = (v) => {
      if (done) return
      done = true
      clearTimeout(t)
      worker.terminate()
      resolve(v)
    }
    const t = setTimeout(() => finish({ hang: true, timeout }), timeout)
    worker.once('message', (m) => finish({ hang: false, ...m }))
    worker.once('error', (e) => finish({ hang: false, ok: false, error: String(e) }))
  })
}
export const marks = (buf, o) => run('readMarks', buf, o)
export const exif = (buf, o) => run('readExif', buf, o)

// seeded PRNG so fuzz runs are reproducible
export function rng(seed) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
