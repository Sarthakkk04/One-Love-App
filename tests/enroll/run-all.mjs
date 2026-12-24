// Runs every enroll-liveness test in sequence (dev server must be on :5173).
//   node tests/enroll/run-all.mjs        (about 15 minutes; exit 1 if anything fails)
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const here = import.meta.dirname
const jobs = [
  [process.execPath, ['--test', join(here, 'reference.test.js'), join(here, 'pick.test.js')]],
  ...['liveness-hints', 'replay', 'mismatch-timeout', 'lifecycle', 'errors', 'soft', 'gate', 'production'].map((n) => [process.execPath, [join(here, n + '.mjs')]]),
]
let bad = 0
for (const [cmd, args] of jobs) {
  console.log('\n=== ' + args.at(-1).split(/[\\/]/).pop())
  const r = spawnSync(cmd, args, { stdio: 'inherit' })
  if (r.status) bad++
}
console.log('\n' + (bad ? bad + ' test file(s) failed' : 'all enroll tests passed'))
process.exit(bad ? 1 : 0)
