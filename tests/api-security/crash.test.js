// Crash resistance: the server must survive every hostile or careless client and
// keep answering /api/health. Each vector runs against a FRESH child server so
// one crash does not mask the others.
//   node --test tests/api-security
import { test } from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { startServer, raw, alive, GOOD } from './_helpers.mjs'

const PORT = 9110

async function withServer(fn) {
  const st = startServer(PORT)
  try {
    await st.ready
    await fn(st)
  } finally {
    await st.stop()
  }
}
const survived = async (st, what) => {
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(
    st.exited,
    null,
    what + ' crashed the server: ' + (st.stderr.split('\n').slice(0, 8).join(' | ')),
  )
  assert.equal(await alive(st.base), true, what + ' left the server unresponsive')
}

// ---- 1. URLs that make `new URL(req.url, 'http://x')` throw (unhandled rejection) ----
const BAD_TARGETS = ['//', '///', '//:', '//[', 'http://[', '//a:b', '//x:99999', 'http://', '//%', '/\\', '/\\?x']
for (const target of BAD_TARGETS) {
  test('request target ' + JSON.stringify(target) + ' does not crash the server', async () => {
    await withServer(async (st) => {
      const r = await raw(PORT, ['GET ' + target + ' HTTP/1.1\r\nHost: x\r\n\r\n'], { wait: 500 })
      await survived(st, 'GET ' + target)
      // Whatever the server answers it must be a clean HTTP error, never silence.
      assert.ok([400, 404].includes(r.status), 'status ' + r.status)
    })
  })
}

// ---- 2. client disconnects mid-body (for await (const c of req) throws "aborted") ----
test('client closing the socket mid-body (content-length not reached) does not crash', async () => {
  await withServer(async (st) => {
    await raw(
      PORT,
      ['POST /api/score HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 5000\r\n\r\n{"items":['],
      { wait: 300, end: true },
    )
    await survived(st, 'half-sent POST then FIN')
  })
})
test('client destroying the socket mid-body (RST-like) does not crash', async () => {
  await withServer(async (st) => {
    await new Promise((resolve) => {
      const s = net.connect(PORT, '127.0.0.1', () => {
        s.write('POST /api/score HTTP/1.1\r\nHost: x\r\nContent-Length: 100000\r\n\r\n' + 'a'.repeat(2000))
        setTimeout(() => {
          s.destroy()
          resolve()
        }, 150)
      })
      s.on('error', () => {})
    })
    await survived(st, 'destroyed socket mid-body')
  })
})
test('client closing mid chunked body does not crash', async () => {
  await withServer(async (st) => {
    await raw(
      PORT,
      ['POST /api/score HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n5\r\n{"ite\r\n'],
      { wait: 300, end: true },
    )
    await survived(st, 'half-sent chunked POST then FIN')
  })
})
test('fetch() aborted by the client mid-upload does not crash', async () => {
  await withServer(async (st) => {
    const ac = new AbortController()
    const body = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('{"items":['))
        setTimeout(() => ac.abort(), 150)
      },
    })
    await fetch(st.base + '/api/score', {
      method: 'POST',
      body,
      duplex: 'half',
      signal: ac.signal,
    }).catch(() => {})
    await survived(st, 'aborted streaming fetch')
  })
})
test('client closing before the response is written does not crash', async () => {
  await withServer(async (st) => {
    const body = JSON.stringify({ items: [{ id: 0, metrics: GOOD, flags: {} }] })
    for (let i = 0; i < 20; i++) {
      await new Promise((resolve) => {
        const s = net.connect(PORT, '127.0.0.1', () => {
          s.write(
            'POST /api/score HTTP/1.1\r\nHost: x\r\nContent-Length: ' + body.length + '\r\n\r\n' + body,
          )
          s.destroy()
          resolve()
        })
        s.on('error', () => {})
      })
    }
    await survived(st, '20 fire-and-forget POSTs')
  })
})

// ---- 3. protocol-level garbage ----
const GARBAGE = {
  'bad request line': 'FOO\r\n\r\n',
  'bad http version': 'GET / HTTP/9.9\r\nHost: x\r\n\r\n',
  'two content-lengths': 'POST /api/score HTTP/1.1\r\nHost: x\r\nContent-Length: 2\r\nContent-Length: 3\r\n\r\n{}',
  'CL + TE smuggling': 'POST /api/score HTTP/1.1\r\nHost: x\r\nContent-Length: 4\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n',
  'bad chunk size': 'POST /api/score HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\nZZ\r\n{}\r\n0\r\n\r\n',
  'negative content-length': 'POST /api/score HTTP/1.1\r\nHost: x\r\nContent-Length: -1\r\n\r\n',
  'huge content-length number': 'POST /api/score HTTP/1.1\r\nHost: x\r\nContent-Length: 99999999999999999999\r\n\r\n',
  'NUL in header': 'GET /api/health HTTP/1.1\r\nHost: x\r\nX-A: a\u0000b\r\n\r\n',
  'NUL in url': 'GET /api/health\u0000 HTTP/1.1\r\nHost: x\r\n\r\n',
  'CONNECT': 'CONNECT x:80 HTTP/1.1\r\nHost: x\r\n\r\n',
  'Upgrade websocket': 'GET /api/health HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n',
  'Expect 100-continue': 'POST /api/score HTTP/1.1\r\nHost: x\r\nExpect: 100-continue\r\nContent-Length: 2\r\n\r\n{}',
  'huge header': 'GET /api/health HTTP/1.1\r\nHost: x\r\nX-A: ' + 'a'.repeat(100000) + '\r\n\r\n',
  'very long url': 'GET /' + 'a'.repeat(100000) + ' HTTP/1.1\r\nHost: x\r\n\r\n',
}
for (const [name, bytes] of Object.entries(GARBAGE)) {
  test('protocol garbage (' + name + ') does not crash the server', async () => {
    await withServer(async (st) => {
      await raw(PORT, [bytes], { wait: 400, end: true })
      await survived(st, name)
    })
  })
}

// ---- 4. pipelining / keep-alive abuse ----
test('1000 pipelined GETs on one socket do not crash or wedge the server', async () => {
  await withServer(async (st) => {
    const one = 'GET /api/health HTTP/1.1\r\nHost: x\r\n\r\n'
    const r = await raw(PORT, [one.repeat(1000)], { wait: 2000 })
    assert.ok(r.status === 200)
    await survived(st, 'pipelining')
  })
})
test('200 simultaneous idle connections do not stop /api/health', async () => {
  await withServer(async (st) => {
    const socks = []
    for (let i = 0; i < 200; i++) {
      const s = net.connect(PORT, '127.0.0.1')
      s.on('error', () => {})
      s.on('connect', () => s.write('POST /api/score HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\n{'))
      socks.push(s)
    }
    await new Promise((r) => setTimeout(r, 800))
    assert.equal(await alive(st.base), true)
    socks.forEach((s) => s.destroy())
    await survived(st, '200 stalled bodies')
  })
})

