import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SafetyNote, TestConfig } from '../shared/types.ts'
import { applyLimits, LIMITS, parseRobots, parseTarget } from './safety.ts'
import { latencyStats } from './stats.ts'

const base: TestConfig = {
  url: 'https://example.com',
  mode: 'load',
  virtualUsers: 5,
  durationSec: 30,
  rampUpSec: 10,
  thinkTimeMs: 1000,
  maxRps: 5,
  pagesToTest: 5,
  stressStartUsers: 5,
  stressStepUsers: 5,
  permissionConfirmed: true,
}

test('robots.txt: longest match wins and Allow beats Disallow on a tie', () => {
  const r = parseRobots(
    `User-agent: *\nDisallow: /umbraco\nDisallow: /search\nAllow: /search/help\nCrawl-delay: 2\nSitemap: https://x.com/sitemap.xml`,
    true,
  )
  assert.equal(r.isAllowed('/'), true)
  assert.equal(r.isAllowed('/umbraco/login'), false)
  assert.equal(r.isAllowed('/search?q=1'), false)
  assert.equal(r.isAllowed('/search/help'), true)
  assert.equal(r.crawlDelaySec, 2)
  assert.deepEqual(r.sitemaps, ['https://x.com/sitemap.xml'])
})

test('robots.txt: a group naming this tool overrides the * group', () => {
  const r = parseRobots(`User-agent: *\nDisallow:\n\nUser-agent: SafeLoadTester\nDisallow: /`, true)
  assert.equal(r.isAllowed('/anything'), false)
})

test('robots.txt: wildcards and $ anchors', () => {
  const r = parseRobots(`User-agent: *\nDisallow: /*.pdf$\nDisallow: /*?print=`, true)
  assert.equal(r.isAllowed('/files/report.pdf'), false)
  assert.equal(r.isAllowed('/files/report.pdf?x'), true)
  assert.equal(r.isAllowed('/page?print=1'), false)
})

test('settings are clamped to the limits, with a note for each change', () => {
  const notes: SafetyNote[] = []
  const c = applyLimits({ ...base, mode: 'stress', virtualUsers: 5000, maxRps: 9999, durationSec: 99_999 }, LIMITS, notes)
  assert.equal(c.mode, 'stress')
  assert.equal(c.virtualUsers, LIMITS.maxUsers)
  assert.equal(c.maxRps, LIMITS.maxRps)
  assert.equal(c.durationSec, LIMITS.maxDurationSec)
  assert.ok(notes.length >= 3)
})

test('bad numbers fall back to safe values', () => {
  const c = applyLimits({ ...base, virtualUsers: Number.NaN, maxRps: -3 }, LIMITS, [])
  assert.equal(c.virtualUsers, 1)
  assert.equal(c.maxRps, 1)
})

test('parseTarget adds https and rejects other schemes and credentials', () => {
  assert.equal(parseTarget('example.com/about').href, 'https://example.com/about')
  assert.throws(() => parseTarget('ftp://example.com'))
  assert.throws(() => parseTarget('https://user:pw@example.com'))
})

test('latency percentiles', () => {
  const s = latencyStats(Array.from({ length: 100 }, (_, i) => i + 1))
  assert.equal(s.p50, 50)
  assert.equal(s.p95, 95)
  assert.equal(s.max, 100)
  assert.equal(s.avg, 51)
})
