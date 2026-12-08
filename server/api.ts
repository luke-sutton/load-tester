// The whole HTTP API as a standard Request → Response handler, shared by the local
// Node server (server/index.ts) and the Netlify function (netlify/functions/api.mts).
import type { EventsPage, SessionInfo, TestConfig } from '../shared/types.ts'
import { authRequired, checkPassword, clearCookie, isAuthenticated, sessionCookie, setupError } from './auth.ts'
import { assertPublicUrl } from './guard.ts'
import { ABANDONED_MS, createJob, HttpError, step, type Job } from './job.ts'
import { checkVerification, parseTarget, UNVERIFIED_LIMITS, VERIFICATION_PATH } from './safety.ts'
import type { Store } from './store.ts'

// A function call, so TypeScript doesn't assume `stage` is unchanged after step() mutates the job.
const isDone = (job: Job) => job.stage === 'done'

export interface ApiOptions {
  store: Store
  hosted: boolean
  /** How long one step may run; keep well under the host's function time limit. */
  stepBudgetMs: number
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } })

async function body<T>(req: Request): Promise<T> {
  const text = await req.text()
  if (text.length > 100_000) throw new HttpError(413, 'Request too large')
  try {
    return JSON.parse(text || '{}') as T
  } catch {
    throw new HttpError(400, 'Invalid JSON')
  }
}

export async function handleApi(req: Request, o: ApiOptions): Promise<Response> {
  try {
    return await route(req, o)
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 400
    return json(status, { error: err instanceof Error ? err.message : String(err) })
  }
}

async function route(req: Request, o: ApiOptions): Promise<Response> {
  const url = new URL(req.url)
  const path = url.pathname.replace(/\/+$/, '')
  const secure = url.protocol === 'https:'
  const method = req.method

  // POSTs must be JSON: browsers can't send that cross-site without permission (CSRF protection).
  if (method === 'POST' && !(req.headers.get('content-type') ?? '').includes('application/json'))
    throw new HttpError(415, 'Expected application/json')

  // ----- Session (no login needed) -----
  const needsAuth = authRequired(o.hosted)
  const problem = setupError(o.hosted)
  const authed = !needsAuth || (!problem && isAuthenticated(req))

  if (path === '/api/session' && method === 'GET') {
    const info: SessionInfo & { setupError: string | null } = {
      hosted: o.hosted,
      authRequired: needsAuth,
      authenticated: authed,
      setupError: problem,
    }
    return json(200, info)
  }
  if (path === '/api/login' && method === 'POST') {
    if (problem) throw new HttpError(503, problem)
    const { password } = await body<{ password?: string }>(req)
    if (!checkPassword(String(password ?? ''))) {
      await new Promise((r) => setTimeout(r, 1000)) // slow down guessing
      throw new HttpError(401, 'Wrong password.')
    }
    return json(200, { ok: true }, { 'set-cookie': sessionCookie(secure) })
  }
  if (path === '/api/logout' && method === 'POST') {
    return json(200, { ok: true }, { 'set-cookie': clearCookie(secure) })
  }

  // ----- Everything below needs a login when hosted -----
  if (problem) throw new HttpError(503, problem)
  if (!authed) throw new HttpError(401, 'Please log in.')

  if (path === '/api/limits' && method === 'GET') {
    return json(200, { unverified: UNVERIFIED_LIMITS, verificationPath: VERIFICATION_PATH, hosted: o.hosted })
  }

  if (path === '/api/verification' && method === 'GET') {
    const target = parseTarget(url.searchParams.get('url') ?? '')
    if (o.hosted) await assertPublicUrl(target)
    return json(200, await checkVerification(target))
  }

  if (path === '/api/tests' && method === 'POST') {
    const config = await body<TestConfig>(req)
    const job = createJob(config)
    if (o.hosted) await assertPublicUrl(parseTarget(config.url))
    const active = await o.store.getActive()
    if (active && Date.now() - active.touchedAt < ABANDONED_MS)
      throw new HttpError(409, 'A test is already running. Stop it or wait for it to finish.')
    await o.store.saveJob(job)
    await o.store.setActive({ id: job.id, touchedAt: Date.now() })
    void o.store.cleanup().catch(() => {})
    return json(201, { id: job.id })
  }

  const m = path.match(/^\/api\/tests\/([\w-]+)\/(step|stop)$/)
  if (m && method === 'POST') {
    const id = m[1]!
    const job = await o.store.getJob(id)
    if (!job) throw new HttpError(404, 'Unknown test')

    if (m[2] === 'stop') {
      await o.store.requestStop(id)
      return json(200, { ok: true })
    }

    const { after = 0 } = await body<{ after?: number }>(req)
    if (job.stage !== 'done') {
      if (job.lockedUntil > Date.now()) throw new HttpError(409, 'This test is already being run from another tab.')
      job.lockedUntil = Date.now() + o.stepBudgetMs + 5000
      await o.store.saveJob(job)
      await o.store.setActive({ id, touchedAt: Date.now() })
      await step(job, { store: o.store, budgetMs: o.stepBudgetMs })
      job.lockedUntil = 0
      await o.store.saveJob(job)
      if (isDone(job)) await o.store.setActive(null)
      else await o.store.setActive({ id, touchedAt: Date.now() })
    }
    const page: EventsPage = { events: job.events.slice(Math.max(0, Number(after) || 0)), done: isDone(job) }
    return json(200, page)
  }

  throw new HttpError(404, 'Not found')
}
