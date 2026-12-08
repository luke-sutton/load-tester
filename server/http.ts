// Every request the tool makes goes through here, so each one is identifiable and paced.

export const USER_AGENT = 'SafeLoadTester/1.0 (+site performance check; honours robots.txt)'
export const ROBOTS_TOKEN = 'safeloadtester'

const BASE_HEADERS: Record<string, string> = {
  'user-agent': USER_AGENT,
  'x-load-test': 'SafeLoadTester',
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-encoding': 'br, gzip, deflate',
}

/** Spaces requests evenly so the total never exceeds `rps`, however many users are waiting. */
export class RateLimiter {
  private next = 0
  private readonly gapMs: number

  constructor(rps: number) {
    this.gapMs = 1000 / Math.max(0.1, rps)
  }

  async take(signal?: AbortSignal): Promise<void> {
    const now = Date.now()
    const slot = Math.max(now, this.next)
    this.next = slot + this.gapMs
    const wait = slot - now
    if (wait > 0) await sleep(wait, signal)
  }
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const t = setTimeout(done, ms)
    function done() {
      clearTimeout(t)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    signal?.addEventListener('abort', done, { once: true })
  })
}

export interface TimedResponse {
  url: string
  status: number
  headers: Headers
  ttfbMs: number
  totalMs: number
  bytes: number
  body: string | null
  error?: string
}

export interface FetchOptions {
  method?: 'GET' | 'HEAD'
  redirect?: 'follow' | 'manual'
  timeoutMs?: number
  readBody?: 'text' | 'discard' | 'none'
  signal?: AbortSignal
  maxBodyBytes?: number
}

type UrlGuard = (url: string) => Promise<void>
let guard: UrlGuard | null = null

/** When set (hosted mode), every URL and every redirect hop is checked before it is requested. */
export function setUrlGuard(g: UrlGuard | null): void {
  guard = g
}

const MAX_HOPS = 5

/** GET/HEAD with timing. Never throws; network failures come back as status 0 with `error`. */
export async function timedFetch(url: string, opts: FetchOptions = {}): Promise<TimedResponse> {
  const { method = 'GET', redirect = 'follow', timeoutMs = 15000, readBody = 'discard', maxBodyBytes = 5_000_000 } = opts
  const signals = [AbortSignal.timeout(timeoutMs)]
  if (opts.signal) signals.push(opts.signal)
  const signal = AbortSignal.any(signals)
  const started = performance.now()
  try {
    let res: Response
    if (guard) {
      // Follow redirects by hand so each hop can be checked.
      let current = url
      for (let hop = 0; ; hop++) {
        await guard(current)
        res = await fetch(current, { method, redirect: 'manual', headers: BASE_HEADERS, signal })
        const loc = res.headers.get('location')
        if (redirect === 'manual' || res.status < 300 || res.status >= 400 || !loc || hop >= MAX_HOPS) break
        await res.body?.cancel()
        current = new URL(loc, current).href
      }
    } else {
      res = await fetch(url, { method, redirect, headers: BASE_HEADERS, signal })
    }
    const ttfbMs = performance.now() - started
    let bytes = 0
    const chunks: Uint8Array[] = []
    if (res.body && readBody !== 'none') {
      const reader = res.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (readBody === 'text' && bytes <= maxBodyBytes) chunks.push(value)
        if (bytes > maxBodyBytes) {
          await reader.cancel()
          break
        }
      }
    } else if (res.body) {
      await res.body.cancel()
    }
    const totalMs = performance.now() - started
    const body = readBody === 'text' ? new TextDecoder().decode(concat(chunks)) : null
    // Prefer the on-the-wire size when the server tells us; otherwise the decoded size.
    const lengthHeader = Number(res.headers.get('content-length'))
    const wireBytes = Number.isFinite(lengthHeader) && lengthHeader > 0 ? lengthHeader : bytes
    return { url: res.url || url, status: res.status, headers: res.headers, ttfbMs, totalMs, bytes: wireBytes, body }
  } catch (err) {
    const totalMs = performance.now() - started
    return {
      url,
      status: 0,
      headers: new Headers(),
      ttfbMs: totalMs,
      totalMs,
      bytes: 0,
      body: null,
      error: describeError(err),
    }
  }
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0))
  let o = 0
  for (const c of chunks) {
    out.set(c, o)
    o += c.byteLength
  }
  return out
}

export function describeError(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === 'TimeoutError') return 'Timeout'
    if (err.name === 'AbortError') return 'Aborted'
    const cause = (err as Error & { cause?: { code?: string } }).cause
    if (cause?.code) return cause.code
    return err.message
  }
  return String(err)
}
