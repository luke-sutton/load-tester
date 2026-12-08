// Local server: the test API (with a live event stream) plus the built dashboard.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import type { TestConfig, TestEvent } from '../shared/types.ts'
import { LIMITS, parseTarget } from './safety.ts'
import { runTest } from './test-run.ts'

const PORT = Number(process.env.PORT ?? 3001)
// Only listen on this machine: a load generator should not be reachable from the network.
const HOST = '127.0.0.1'
const DIST = join(import.meta.dirname, '..', 'dist')
/** If the dashboard is closed mid-test, stop the test after this long without a viewer. */
const NO_VIEWER_STOP_MS = 15_000

interface Test {
  id: string
  events: TestEvent[]
  listeners: Set<ServerResponse>
  controller: AbortController
  done: boolean
  createdAt: number
  orphanTimer: NodeJS.Timeout | null
}

const tests = new Map<string, Test>()
let running: Test | null = null

function emit(test: Test, event: TestEvent) {
  if (event.type === 'complete') event.report.id = test.id
  test.events.push(event)
  const data = `data: ${JSON.stringify(event)}\n\n`
  for (const res of test.listeners) res.write(data)
}

/** Closing the dashboard stops the test, so nothing keeps running unattended. */
function watchViewers(test: Test) {
  if (test.orphanTimer) clearTimeout(test.orphanTimer)
  test.orphanTimer = null
  if (test.done || test.listeners.size > 0) return
  test.orphanTimer = setTimeout(() => {
    if (!test.done && test.listeners.size === 0) test.controller.abort('Stopped because the dashboard was closed.')
  }, NO_VIEWER_STOP_MS)
}

async function startTest(config: TestConfig): Promise<Test> {
  const test: Test = {
    id: randomUUID(),
    events: [],
    listeners: new Set(),
    controller: new AbortController(),
    done: false,
    createdAt: Date.now(),
    orphanTimer: null,
  }
  tests.set(test.id, test)
  running = test
  watchViewers(test) // the dashboard connects straight away; if it never does, stop
  void runTest(config, (e) => emit(test, e), test.controller.signal).finally(() => {
    test.done = true
    running = null
    if (test.orphanTimer) clearTimeout(test.orphanTimer)
    for (const res of test.listeners) res.end()
    test.listeners.clear()
  })
  return test
}

// ---------- HTTP ----------

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let raw = ''
  for await (const chunk of req) {
    raw += chunk
    if (raw.length > 100_000) throw new Error('Request too large')
  }
  return JSON.parse(raw || '{}')
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.json': 'application/json',
}

function serveStatic(req: IncomingMessage, res: ServerResponse) {
  if (!existsSync(DIST)) {
    res.writeHead(404, { 'content-type': 'text/plain' })
    return res.end('Dashboard not built. Run "npm run build", or use "npm run dev" during development.')
  }
  const path = normalize(decodeURIComponent((req.url ?? '/').split('?')[0]!)).replace(/^(\.\.[/\\])+/, '')
  let file = join(DIST, path)
  if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html')
  res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' })
  createReadStream(file).pipe(res)
}

const server = createServer(async (req, res) => {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname

  try {
    if (path === '/api/limits' && req.method === 'GET') return json(res, 200, LIMITS)

    if (path === '/api/tests' && req.method === 'POST') {
      // JSON only, so other websites open in your browser can't start a test (CSRF).
      if (!(req.headers['content-type'] ?? '').includes('application/json')) return json(res, 415, { error: 'Expected JSON' })
      if (running) return json(res, 409, { error: 'A test is already running. Stop it or wait for it to finish.' })
      const config = (await readJson(req)) as TestConfig
      parseTarget(config.url) // validate early for a clear error
      if (!config.permissionConfirmed) return json(res, 400, { error: 'Please confirm you have permission to test this site.' })
      const test = await startTest(config)
      return json(res, 201, { id: test.id })
    }

    const m = path.match(/^\/api\/tests\/([\w-]+)\/(events|stop)$/)
    if (m) {
      const test = tests.get(m[1]!)
      if (!test) return json(res, 404, { error: 'Unknown test' })
      if (m[2] === 'stop' && req.method === 'POST') {
        test.controller.abort()
        return json(res, 200, { ok: true })
      }
      if (m[2] === 'events' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
        for (const e of test.events) res.write(`data: ${JSON.stringify(e)}\n\n`)
        if (test.done) return res.end()
        test.listeners.add(res)
        watchViewers(test)
        req.on('close', () => {
          test.listeners.delete(res)
          watchViewers(test)
        })
        return
      }
    }

    if (path.startsWith('/api/')) return json(res, 404, { error: 'Not found' })
    return serveStatic(req, res)
  } catch (err) {
    return json(res, 400, { error: err instanceof Error ? err.message : String(err) })
  }
})

// Forget finished tests after an hour.
setInterval(() => {
  for (const [id, t] of tests) if (t.done && Date.now() - t.createdAt > 3_600_000) tests.delete(id)
}, 600_000).unref()

server.listen(PORT, HOST, () => {
  console.log(`Load tester API listening on http://${HOST}:${PORT}`)
  if (existsSync(DIST)) console.log(`Dashboard: http://localhost:${PORT}`)
})
