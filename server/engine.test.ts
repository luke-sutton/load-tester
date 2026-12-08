// End-to-end checks of the analyser and load engine against a fake Umbraco-like site on localhost.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { SafetyNote, TestConfig, TestEvent, TestReport } from '../shared/types.ts'
import { runLoad } from './runner.ts'
import { LIMITS } from './safety.ts'
import { runTest } from './test-run.ts'

let server: Server
let origin = ''
let inFlight = 0
let mode: 'normal' | 'ratelimit' = 'normal'

const page = (title: string) => `<!doctype html><html><head><title>${title}</title>
<link rel="stylesheet" href="/css/site.css">
<script src="/App_Plugins/widget/widget.js"></script>
</head><body>
<form method="post"><input type="hidden" name="ufprt" value="abc"></form>
<img src="/media/abcd1234/photo.jpg">
<a href="/about">About</a> <a href="/contact">Contact</a> <a href="/private/x">Private</a>
</body></html>`

before(async () => {
  server = createServer(async (req, res) => {
    const url = req.url ?? '/'
    if (url === '/robots.txt') return res.end('User-agent: *\nDisallow: /private\n')
    if (url === '/sitemap.xml')
      return res.end(`<urlset>${['/', '/about', '/news', '/contact', '/private/a'].map((p) => `<loc>${origin}${p}</loc>`).join('')}</urlset>`)
    if (url === '/umbraco') {
      res.writeHead(302, { location: '/umbraco/login' })
      return res.end()
    }
    if (url === '/css/site.css') {
      res.writeHead(200, { 'content-type': 'text/css' })
      return res.end('body{color:red}'.repeat(300))
    }
    if (url.startsWith('/media/')) {
      res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': 400_000 })
      return res.end(Buffer.alloc(400_000))
    }
    if (url.startsWith('/App_Plugins/')) {
      res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'public, max-age=31536000' })
      return res.end('console.log(1)')
    }
    if (mode === 'ratelimit') {
      res.writeHead(429)
      return res.end()
    }
    // Pages slow down as more requests are in flight: a site that runs out of capacity.
    inFlight++
    await new Promise((r) => setTimeout(r, 20 + inFlight * inFlight * 15))
    inFlight--
    res.writeHead(200, {
      'content-type': 'text/html',
      'cache-control': 'private',
      'set-cookie': 'ARRAffinity=abc; path=/',
      'x-powered-by': 'ASP.NET',
      server: 'Kestrel',
    })
    res.end(page(url))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

after(() => server.close())

const config = (over: Partial<TestConfig> = {}): TestConfig => ({
  url: origin + '/',
  mode: 'load',
  virtualUsers: 4,
  durationSec: 5,
  rampUpSec: 1,
  thinkTimeMs: 0,
  maxRps: 20,
  pagesToTest: 3,
  stressStartUsers: 2,
  stressStepUsers: 4,
  permissionConfirmed: true,
  ...over,
})

async function run(c: TestConfig, signal = new AbortController().signal) {
  const events: TestEvent[] = []
  await runTest(c, (e) => events.push(e), signal)
  const report = (events.find((e) => e.type === 'complete') as { report: TestReport } | undefined)?.report
  return { events, report }
}

const loadOpts = (over: Partial<TestConfig>, notes: string[] = [], signal = new AbortController().signal) => ({
  config: config(over),
  pages: [origin + '/'],
  limits: LIMITS,
  baselineMs: 40,
  signal,
  onTick: () => {},
  onSafety: (n: SafetyNote) => notes.push(n.message),
})

test('quick check: analyses the page, detects Umbraco and produces Umbraco findings', async () => {
  const { events, report: r } = await run(config({ mode: 'performance' }))
  assert.ok(r, JSON.stringify(events.filter((e) => e.type === 'error')))
  assert.equal(r.load, null)
  assert.equal(r.analysis?.ttfbWarmMs.length, 4)
  assert.equal(r.analysis?.counts.renderBlockingScripts, 1)
  assert.deepEqual(r.analysis?.setCookies, ['ARRAffinity'])
  assert.ok(r.analysis?.assets.some((a) => a.type === 'image' && a.bytes === 400_000))
  assert.equal(r.umbraco?.detected, true)
  assert.equal(r.umbraco?.backofficeExposed, true)
  const ids = r.findings.map((f) => f.id)
  for (const want of ['html-not-cacheable', 'cookies-on-public-page', 'big-images', 'umbraco-media-resize', 'umbraco-backoffice', 'render-blocking', 'version-headers'])
    assert.ok(ids.includes(want), `expected finding ${want}, got ${ids.join(', ')}`)
  const safetyEvents = events.filter((e) => e.type === 'safety').map((e) => (e as { note: SafetyNote }).note.message)
  assert.equal(new Set(safetyEvents).size, safetyEvents.length, 'no safety note should be sent twice')
})

test('load test: uses sitemap pages (skipping robots-disallowed ones) and respects the rate cap', async () => {
  const { report: r } = await run(config({ maxRps: 5, durationSec: 5, rampUpSec: 0 }))
  assert.ok(r?.load, 'expected load results')
  assert.equal(r.pages.length, 3)
  assert.ok(r.pages.every((p) => !p.includes('/private')), 'robots-disallowed pages must be skipped')
  assert.deepEqual(r.load.timeline.map((p) => p.second), [1, 2, 3, 4, 5])
  assert.ok(r.load.rps <= 5.5, `rps ${r.load.rps} exceeded the ceiling`)
  assert.equal(r.load.stoppedEarly, false)
})

test('a test needs the permission box ticked', async () => {
  const { events, report } = await run(config({ permissionConfirmed: false }))
  assert.equal(report, undefined)
  assert.ok(events.some((e) => e.type === 'error' && /permission/.test(e.message)))
})

test('stress test finds a breaking point and stops', async () => {
  const notes: string[] = []
  const r = await runLoad(loadOpts({ mode: 'stress', virtualUsers: 30, stressStartUsers: 2, stressStepUsers: 8, durationSec: 2, maxRps: 200 }, notes))
  assert.ok(r.breakingPoint, `expected a breaking point; steps: ${JSON.stringify(r.stressSteps)}`)
  assert.ok(r.breakingPoint.users < 30, 'should stop before reaching the maximum')
  assert.ok(notes.some((n) => n.includes('Breaking point')))
})

test('a 429 response stops the test immediately', async () => {
  mode = 'ratelimit'
  try {
    const r = await runLoad(loadOpts({ durationSec: 10, rampUpSec: 0 }))
    assert.equal(r.stoppedEarly, true)
    assert.match(r.stopReason ?? '', /429/)
    assert.ok(r.durationSec <= 2, `took ${r.durationSec}s to stop`)
    assert.ok(r.totalRequests <= 8, `sent ${r.totalRequests} requests after a 429`)
  } finally {
    mode = 'normal'
  }
})

test('the user can stop a test', async () => {
  const ac = new AbortController()
  setTimeout(() => ac.abort(), 1500)
  const r = await runLoad(loadOpts({ durationSec: 30 }, [], ac.signal))
  assert.equal(r.stopReason, 'Stopped by you.')
  assert.ok(r.durationSec <= 3)
})
