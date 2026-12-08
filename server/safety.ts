import type { Limits, SafetyNote, TestConfig } from '../shared/types.ts'
import { ROBOTS_TOKEN, timedFetch } from './http.ts'

/**
 * Upper bounds on what any test may do. The dashboard starts well below these; they stop a
 * typo (e.g. 2000 users) from turning into something that could take a site down.
 */
export const LIMITS: Limits = {
  maxUsers: 200,
  maxDurationSec: 600,
  maxRps: 200,
  maxPages: 50,
  maxTotalRequests: 100_000,
  maxTotalSec: 1800,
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

/** Clamp the requested settings to the limits and record every change made. */
export function applyLimits(config: TestConfig, limits: Limits, notes: SafetyNote[]): TestConfig {
  const c = { ...config }
  const clamp = (key: keyof TestConfig, max: number, label: string, min = 1) => {
    const v = Number(c[key])
    const safe = Math.min(Math.max(Number.isFinite(v) ? v : min, min), max)
    if (safe !== v)
      notes.push({
        level: 'warn',
        message: safe < v ? `${label} reduced from ${v} to ${safe} (the maximum allowed).` : `${label} raised from ${v} to the minimum of ${safe}.`,
      })
    ;(c as Record<string, unknown>)[key] = safe
  }
  clamp('virtualUsers', limits.maxUsers, 'Users')
  clamp('durationSec', limits.maxDurationSec, 'Duration', 5)
  clamp('maxRps', limits.maxRps, 'Requests per second')
  clamp('pagesToTest', limits.maxPages, 'Pages')
  if (c.mode === 'load') clamp('rampUpSec', Math.min(120, c.durationSec), 'Ramp-up', 0)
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
