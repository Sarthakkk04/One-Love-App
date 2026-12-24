// Loads the REAL source of readExif / readMarks / panelsOf out of analysis.js
// (they are not exported and the file imports browser-only modules), without
// modifying it. The extracted text is evaluated unchanged, so a bug in the
// source is a bug here. Used by the node:test suites and by worker threads.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const ANALYSIS = join(ROOT, 'analysis.js')

function slice(src, startRe, endRe) {
  const a = src.search(startRe)
  if (a < 0) throw new Error('cannot find ' + startRe)
  const rest = src.slice(a)
  const b = rest.search(endRe)
  if (b < 0) throw new Error('cannot find end ' + endRe)
  return rest.slice(0, b)
}

export function source() {
  const src = readFileSync(ANALYSIS, 'utf8')
  return [
    slice(src, /^async function readExif/m, /^\/\/ -+ AI-content markers/m),
    slice(src, /^const AI_MARK/m, /^\/\/ -+ collage detection/m),
    slice(src, /^function panelsOf/m, /^\/\/ -+ pose, gaze/m),
  ].join('\n')
}

// Returns { readExif, readMarks, panelsOf, AI_MARK }
export function load() {
  const body = source() + '\nreturn { readExif, readMarks, panelsOf, AI_MARK }'
  return new Function(body)()
}
