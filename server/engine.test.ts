// End-to-end checks against a fake Umbraco-like site on localhost, driven through the same
// API calls the dashboard makes (create a test, then call /step until it is done).
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { EventsPage, TestConfig, TestEvent, TestReport } from '../shared/types.ts'
import { handleApi } from './api.ts'
import { isPublicAddress } from './guard.ts'
import { newLoadState, runChunk, summarise } from './runner.ts'
import { setHosted, VERIFIED_LIMITS } from './safety.ts'
import { MemoryStore } from './store.ts'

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

type Api = (path: string, init?: { method?: string; body?: unknown; cookie?: string }) => Promise<Response>
function makeApi(opts: { hosted: boolean; stepBudgetMs: number; store?: MemoryStore }): Api {
  const store = opts.store ?? new MemoryStore()
  return (path, init = {}) =>
    handleApi(
      new Request('http://localhost' + path, {
        method: init.method ?? (init.body ? 'POST' : 'GET'),
        headers: { 'content-type': 'application/json', ...(init.cookie ? { cookie: init.cookie } : {}) },
        body: init.body ? JSON.stringify(init.body) : undefined,
      }),
      { store, hosted: opts.hosted, stepBudgetMs: opts.stepBudgetMs },
    )
}

/** Do what the dashboard does: keep calling /step until the test is done. */
async function drive(api: Api, id: string, onStep?: (n: number) => void): Promise<{ events: TestEvent[]; steps: number }> {
  const events: TestEvent[] = []
  for (let steps = 1; steps < 200; steps++) {
    onStep?.(steps)
    const res = await api(`/api/tests/${id}/step`, { body: { after: events.length } })
    assert.equal(res.status, 200, await res.clone().text())
    const page = (await res.json()) as EventsPage
    events.push(...page.events)
    if (page.done) return { events, steps }
  }
  throw new Error('test never finished')
}

const reportOf = (events: TestEvent[]) => (events.find((e) => e.type === 'complete') as { report: TestReport } | undefined)?.report

test('quick check: analyses the page, detects Umbraco, and spreads work over several short steps', async () => {
  const api = makeApi({ hosted: false, stepBudgetMs: 2500 })
  const res = await api('/api/tests', { body: config({ mode: 'performance' }) })
  assert.equal(res.status, 201)
  const { id } = (await res.json()) as { id: string }
  const { events, steps } = await drive(api, id)
  const r = reportOf(events)
  assert.ok(r, JSON.stringify(events.filter((e) => e.type === 'error')))
  assert.ok(steps >= 2, 'expected the work to be split across steps')
  assert.equal(r.load, null)
  assert.equal(r.analysis?.ttfbWarmMs.length, 4)
  assert.equal(r.analysis?.counts.renderBlockingScripts, 1)
  assert.ok(r.analysis?.assets.some((a) => a.type === 'image' && a.bytes === 400_000))
  assert.equal(r.umbraco?.detected, true)
  assert.equal(r.umbraco?.backofficeExposed, true)
  const ids = r.findings.map((f) => f.id)
  for (const want of ['html-not-cacheable', 'cookies-on-public-page', 'big-images', 'umbraco-media-resize', 'umbraco-backoffice', 'render-blocking', 'version-headers'])
    assert.ok(ids.includes(want), `expected finding ${want}, got ${ids.join(', ')}`)
})

test('load test runs across several steps with a continuous timeline and respects the rate cap', async () => {
  const api = makeApi({ hosted: false, stepBudgetMs: 4000 })
  const { id } = (await (await api('/api/tests', { body: config({ maxRps: 5, durationSec: 8, rampUpSec: 0 }) })).json()) as { id: string }
  const { events } = await drive(api, id)
  const r = reportOf(events)!
  assert.ok(r.load, 'expected load results')
  assert.equal(r.pages.length, 3)
  assert.ok(r.pages.every((p) => !p.includes('/private')), 'robots-disallowed pages must be skipped')
  assert.deepEqual(
    r.load.timeline.map((p) => p.second),
    Array.from({ length: 8 }, (_, i) => i + 1),
  )
  assert.ok(r.load.rps <= 5.6, `rps ${r.load.rps} exceeded the ceiling`)
  assert.ok(r.load.totalRequests >= 25, `only ${r.load.totalRequests} requests`)
  assert.equal(r.load.stoppedEarly, false)
})

test('stopping a test from the dashboard ends it with a report', async () => {
  const store = new MemoryStore()
  const api = makeApi({ hosted: false, stepBudgetMs: 4000, store })
  const { id } = (await (await api('/api/tests', { body: config({ durationSec: 60 }) })).json()) as { id: string }
  const { events } = await drive(api, id, (n) => {
    if (n === 4) void api(`/api/tests/${id}/stop`, { body: {} })
  })
  const r = reportOf(events)!
  assert.equal(r.load?.stopReason, 'Stopped by you.')
  assert.ok((r.load?.durationSec ?? 99) < 20)
})

test('only one test runs at a time', async () => {
  const api = makeApi({ hosted: false, stepBudgetMs: 4000 })
  assert.equal((await api('/api/tests', { body: config() })).status, 201)
  assert.equal((await api('/api/tests', { body: config() })).status, 409)
})

const chunkOpts = (over: Partial<TestConfig>, extra: { baselineMs?: number; onSafety?: (m: string) => void } = {}) => {
  const c = config(over)
  return {
    config: c,
    pages: [origin + '/'],
    limits: VERIFIED_LIMITS,
    baselineMs: extra.baselineMs ?? 40,
    budgetSec: 3,
    isStopRequested: async () => false,
    onTick: () => {},
    onSafety: (n: { message: string }) => extra.onSafety?.(n.message),
  }
}

test('stress test finds a breaking point across chunks and stops', async () => {
  const notes: string[] = []
  const o = chunkOpts({ mode: 'stress', virtualUsers: 30, stressStartUsers: 2, stressStepUsers: 8, durationSec: 2, maxRps: 200 }, { onSafety: (m) => notes.push(m) })
  let state = newLoadState(o.config, VERIFIED_LIMITS)
  for (let i = 0; i < 10 && !state.finished; i++) {
    state = JSON.parse(JSON.stringify(state)) // as if saved and reloaded between steps
    await runChunk(state, o)
  }
  const r = summarise(state, o.pages)
  assert.ok(r.breakingPoint, `expected a breaking point; steps: ${JSON.stringify(r.stressSteps)}`)
  assert.ok(r.breakingPoint.users < 30, 'should stop before reaching the maximum')
  assert.ok(notes.some((n) => n.includes('Breaking point')))
})

test('a 429 response stops the test immediately', async () => {
  mode = 'ratelimit'
  try {
    const o = chunkOpts({ durationSec: 10, rampUpSec: 0 })
    const state = newLoadState(o.config, VERIFIED_LIMITS)
    await runChunk(state, o)
    assert.equal(state.finished, true)
    assert.match(state.stopReason ?? '', /429/)
    assert.ok(state.elapsedSec <= 1, `ran ${state.elapsedSec}s after a 429`)
    assert.ok(state.samples.at.length <= 8, `sent ${state.samples.at.length} requests after a 429`)
  } finally {
    mode = 'normal'
  }
})

test('hosted mode: needs setup, then a password, and blocks private addresses', async () => {
  const saved = { pw: process.env.APP_PASSWORD, secret: process.env.VERIFICATION_SECRET }
  setHosted(true)
  try {
    delete process.env.APP_PASSWORD
    const api = makeApi({ hosted: true, stepBudgetMs: 4000 })
    assert.equal((await api('/api/limits')).status, 503, 'must refuse to run without a password configured')

    process.env.APP_PASSWORD = 'correct horse battery'
    process.env.VERIFICATION_SECRET = 'x'.repeat(40)
    assert.equal((await api('/api/limits')).status, 401)
    assert.equal((await api('/api/login', { body: { password: 'nope' } })).status, 401)
    const login = await api('/api/login', { body: { password: 'correct horse battery' } })
    assert.equal(login.status, 200)
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!
    assert.equal((await api('/api/limits', { cookie })).status, 200)

    for (const url of [origin + '/', 'http://localhost/', 'http://169.254.169.254/latest/meta-data/', 'http://10.0.0.5/']) {
      const res = await api('/api/tests', { body: config({ url }), cookie })
      assert.equal(res.status, 400, `${url} should be refused`)
      assert.match(((await res.json()) as { error: string }).error, /private or internal/)
    }
  } finally {
    setHosted(false)
    process.env.APP_PASSWORD = saved.pw ?? ''
    if (!saved.pw) delete process.env.APP_PASSWORD
    if (saved.secret) process.env.VERIFICATION_SECRET = saved.secret
    else delete process.env.VERIFICATION_SECRET
  }
})

test('address guard', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1', '0.0.0.0'])
    assert.equal(isPublicAddress(ip), false, ip)
  for (const ip of ['8.8.8.8', '104.16.0.1', '2606:4700::1111']) assert.equal(isPublicAddress(ip), true, ip)
})
