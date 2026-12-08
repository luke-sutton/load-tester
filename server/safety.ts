import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Limits, SafetyNote, TestConfig, VerificationInfo } from '../shared/types.ts'
import { ROBOTS_TOKEN, timedFetch } from './http.ts'

/**
 * Limits for sites you have not proved you own: a light test that a healthy site
 * will barely notice (5 requests/second is about what a few real visitors make).
 */
export const UNVERIFIED_LIMITS: Limits = {
  maxUsers: 10,
  maxDurationSec: 60,
  maxRps: 5,
  maxPages: 10,
  maxTotalRequests: 400,
  maxTotalSec: 90,
  stressAllowed: false,
}

/** Limits once the site owner has put the verification file on the site. */
export const VERIFIED_LIMITS: Limits = {
  maxUsers: 200,
  maxDurationSec: 600,
  maxRps: 200,
  maxPages: 50,
  maxTotalRequests: 100_000,
  // Netlify background functions are stopped at 15 minutes; leave room for analysis and the report.
  maxTotalSec: 720,
  stressAllowed: true,
}

export const VERIFICATION_PATH = '/.well-known/load-tester-verification.txt'

let cachedSecret: string | null = null

/**
 * The install's private secret. Hosted copies must set VERIFICATION_SECRET; locally it is
 * generated once into .load-tester/secret (git-ignored).
 */
export function serverSecret(): string {
  if (cachedSecret) return cachedSecret
  const fromEnv = process.env.VERIFICATION_SECRET?.trim()
  if (fromEnv) {
    if (fromEnv.length < 32) throw new Error('VERIFICATION_SECRET must be at least 32 characters.')
    return (cachedSecret = fromEnv)
  }
  if (isHosted()) throw new Error('VERIFICATION_SECRET is not set. Add it in Netlify under Site configuration → Environment variables.')
  const dir = join(import.meta.dirname, '..', '.load-tester')
  const file = join(dir, 'secret')
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 })
  }
  return (cachedSecret = readFileSync(file, 'utf8').trim())
}

let hosted = false
/** Hosted mode: no localhost shortcut, private addresses blocked, login required. */
export function setHosted(value: boolean): void {
  hosted = value
}
export function isHosted(): boolean {
  return hosted
}

/** Token is unique to this install and host, so nobody else can reuse your verification file. */
export function tokenFor(host: string): string {
  return 'slt-' + createHash('sha256').update(`${serverSecret()}:${host.toLowerCase()}`).digest('hex').slice(0, 32)
}

export function parseTarget(raw: string): URL {
  let input = raw.trim()
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) input = 'https://' + input
  const url = new URL(input)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http and https addresses can be tested.')
  if (url.username || url.password) throw new Error('Addresses with usernames or passwords are not supported.')
  url.hash = ''
  return url
}

export function isLocalHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase()
  return h === 'localhost' || h.endsWith('.localhost') || h === '127.0.0.1' || h === '::1'
}

export async function checkVerification(target: URL, timeoutMs = 8000): Promise<VerificationInfo> {
  const host = target.host
  const token = tokenFor(host)
  const fileUrl = `${target.origin}${VERIFICATION_PATH}`
  if (!hosted && isLocalHost(target.hostname)) {
    return { host, token, fileUrl, verified: true, reason: 'Local address: treated as your own machine.', limits: VERIFIED_LIMITS }
  }
  const res = await timedFetch(fileUrl, { readBody: 'text', timeoutMs, maxBodyBytes: 10_000 })
  const verified = res.status === 200 && (res.body ?? '').includes(token)
  const reason = verified
    ? 'Verification file found: higher limits and stress testing unlocked.'
    : res.status === 0
      ? `Could not reach the site (${res.error}).`
      : res.status === 200
        ? 'Verification file found, but it does not contain this token.'
        : `No verification file (HTTP ${res.status}). Light limits apply.`
  return { host, token, fileUrl, verified, reason, limits: verified ? VERIFIED_LIMITS : UNVERIFIED_LIMITS }
}

/** Clamp the requested settings to the limits and record every change made. */
export function applyLimits(config: TestConfig, limits: Limits, notes: SafetyNote[]): TestConfig {
  const c = { ...config }
  const clamp = (key: keyof TestConfig, max: number, label: string, min = 1) => {
    const v = Number(c[key])
    const safe = Math.min(Math.max(Number.isFinite(v) ? v : min, min), max)
    if (safe !== v)
      notes.push({
        level: 'warn',
        message: safe < v ? `${label} reduced from ${v} to ${safe} (limit for this site).` : `${label} raised from ${v} to the minimum of ${safe}.`,
      })
    ;(c as Record<string, unknown>)[key] = safe
  }
  if (c.mode === 'stress' && !limits.stressAllowed) {
    c.mode = 'load'
    notes.push({ level: 'warn', message: 'Stress testing needs ownership verification, so a light load test ran instead.' })
  }
  clamp('virtualUsers', limits.maxUsers, 'Users')
  clamp('durationSec', limits.maxDurationSec, 'Duration', 5)
  clamp('maxRps', limits.maxRps, 'Requests per second')
  clamp('pagesToTest', limits.maxPages, 'Pages')
  clamp('rampUpSec', Math.min(120, c.durationSec), 'Ramp-up', 0)
  clamp('thinkTimeMs', 30_000, 'Think time', 0)
  clamp('stressStartUsers', c.virtualUsers, 'Stress start users')
  clamp('stressStepUsers', c.virtualUsers, 'Stress step size')
  return c
}

// ---------- robots.txt ----------

interface RobotsRule {
  allow: boolean
  pattern: string
}

export interface Robots {
  found: boolean
  rules: RobotsRule[]
  crawlDelaySec: number | null
  sitemaps: string[]
  isAllowed(path: string): boolean
}

export async function fetchRobotsText(origin: string, timeoutMs = 8000): Promise<{ text: string; found: boolean }> {
  const res = await timedFetch(`${origin}/robots.txt`, { readBody: 'text', timeoutMs, maxBodyBytes: 500_000 })
  return res.status === 200 ? { text: res.body ?? '', found: true } : { text: '', found: false }
}

export function parseRobots(text: string, found: boolean): Robots {
  type Group = { agents: string[]; rules: RobotsRule[]; delay: number | null }
  const groups: Group[] = []
  const sitemaps: string[] = []
  let current: Group | null = null
  let lastWasAgent = false
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*/, '').trim()
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/)
    if (!m) continue
    const key = m[1]!.toLowerCase()
    const value = m[2]!.trim()
    if (key === 'sitemap') {
      sitemaps.push(value)
      continue
    }
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [], delay: null }
        groups.push(current)
      }
      current.agents.push(value.toLowerCase())
      lastWasAgent = true
      continue
    }
    lastWasAgent = false
    if (!current) continue
    if (key === 'disallow' && value) current.rules.push({ allow: false, pattern: value })
    if (key === 'allow' && value) current.rules.push({ allow: true, pattern: value })
    if (key === 'crawl-delay') {
      const d = Number(value)
      if (Number.isFinite(d) && d > 0) current.delay = d
    }
  }
  const specific = groups.filter((g) => g.agents.some((a) => a !== '*' && ROBOTS_TOKEN.includes(a)))
  const chosen = specific.length ? specific : groups.filter((g) => g.agents.includes('*'))
  const rules = chosen.flatMap((g) => g.rules)
  const delays = chosen.map((g) => g.delay).filter((d): d is number => d !== null)
  return {
    found,
    rules,
    sitemaps,
    crawlDelaySec: delays.length ? Math.max(...delays) : null,
    isAllowed(path: string) {
      // Longest matching rule wins; Allow wins a tie.
      let best: RobotsRule | null = null
      for (const r of rules) {
        if (!matches(r.pattern, path)) continue
        if (!best || r.pattern.length > best.pattern.length || (r.pattern.length === best.pattern.length && r.allow)) best = r
      }
      return best ? best.allow : true
    },
  }
}

function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$')
  const body = anchored ? pattern.slice(0, -1) : pattern
  const re = new RegExp('^' + body.split('*').map(escapeRe).join('.*') + (anchored ? '$' : ''))
  return re.test(path)
}

function escapeRe(s: string): string {
  return s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
}
