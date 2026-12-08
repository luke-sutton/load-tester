import tls from 'node:tls'
import type { AssetInfo, PageAnalysis, UmbracoInfo } from '../shared/types.ts'
import { RateLimiter, timedFetch } from './http.ts'
import type { Robots } from './safety.ts'

const MAX_ASSETS = 40
const MAX_REDIRECTS = 5

type Attrs = Record<string, string>

/** Small tolerant tag scanner; good enough for finding assets and links in real-world HTML. */
export function findTags(html: string, name: string): Attrs[] {
  const out: Attrs[] = []
  const re = new RegExp(`<${name}\\b([^>]*)>`, 'gi')
  for (const m of html.matchAll(re)) {
    const attrs: Attrs = {}
    for (const a of m[1]!.matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
      attrs[a[1]!.toLowerCase()] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? '')
    }
    out.push(attrs)
  }
  return out
}

function decodeEntities(s: string): string {
  return s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
}

function resolve(href: string | undefined, base: string): URL | null {
  if (!href || href.startsWith('data:') || href.startsWith('javascript:') || href.startsWith('#')) return null
  try {
    const u = new URL(href, base)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : null
  } catch {
    return null
  }
}

export function maxAge(cacheControl: string): number | null {
  const m = cacheControl.match(/(?:s-maxage|max-age)\s*=\s*(\d+)/i)
  return m ? Number(m[1]) : null
}

function headerObject(h: Headers): Record<string, string> {
  const out: Record<string, string> = {}
  h.forEach((v, k) => {
    if (k !== 'set-cookie') out[k] = v
  })
  return out
}

/** Milliseconds left before `deadline`, never less than a small floor. */
export function left(deadline: number, cap = 15000): number {
  return Math.max(800, Math.min(cap, deadline - Date.now()))
}

function negotiateProtocol(url: URL, timeoutMs: number): Promise<string> {
  if (url.protocol === 'http:') return Promise.resolve('HTTP/1.1 (no TLS)')
  return new Promise((done) => {
    const socket = tls.connect({
      host: url.hostname,
      port: Number(url.port) || 443,
      servername: url.hostname,
      ALPNProtocols: ['h2', 'http/1.1'],
      timeout: timeoutMs,
    })
    const finish = (p: string) => {
      socket.destroy()
      done(p)
    }
    socket.once('secureConnect', () => finish(socket.alpnProtocol === 'h2' ? 'HTTP/2' : 'HTTP/1.1'))
    socket.once('error', () => finish('unknown'))
    socket.once('timeout', () => finish('unknown'))
  })
}

export type AssetCandidate = [url: string, type: AssetInfo['type']]

export interface LoadedPage {
  analysis: PageAnalysis
  html: string
  /** Files to fetch, same-origin first, already limited to MAX_ASSETS. */
  assetQueue: AssetCandidate[]
}

/** Step 1 of the analysis: follow redirects, fetch the page once and list its files. */
export async function loadPage(target: URL, limiter: RateLimiter, deadline: number): Promise<LoadedPage> {
  const redirects: { url: string; status: number }[] = []
  let current = target.href
  let first = await timedFetch(current, { redirect: 'manual', readBody: 'text', timeoutMs: left(deadline) })
  while (first.status >= 300 && first.status < 400 && redirects.length < MAX_REDIRECTS) {
    const loc = first.headers.get('location')
    if (!loc) break
    redirects.push({ url: current, status: first.status })
    current = new URL(loc, current).href
    await limiter.take()
    first = await timedFetch(current, { redirect: 'manual', readBody: 'text', timeoutMs: left(deadline) })
  }
  if (first.status === 0) throw new Error(`Could not load ${current}: ${first.error}`)

  const html = first.body ?? ''
  const finalUrl = current
  const headers = first.headers
  const setCookies = headers.getSetCookie().map((c) => c.split(';')[0]!.split('=')[0]!)

  const head = html.split(/<\/head>/i)[0] ?? ''
  const stylesheets = findTags(html, 'link').filter((l) => (l.rel ?? '').toLowerCase().split(/\s+/).includes('stylesheet'))
  const scripts = findTags(html, 'script')
  const externalScripts = scripts.filter((s) => s.src)
  const renderBlocking = findTags(head, 'script').filter(
    (s) => s.src && !('async' in s) && !('defer' in s) && (s.type ?? '').toLowerCase() !== 'module',
  )
  const images = findTags(html, 'img')
  const fonts = findTags(html, 'link').filter((l) => (l.rel ?? '').includes('preload') && l.as === 'font')

  const candidates = new Map<string, AssetInfo['type']>()
  const add = (href: string | undefined, type: AssetInfo['type']) => {
    const u = resolve(href, finalUrl)
    if (u && !candidates.has(u.href)) candidates.set(u.href, type)
  }
  stylesheets.forEach((l) => add(l.href, 'css'))
  externalScripts.forEach((s) => add(s.src, 'js'))
  fonts.forEach((l) => add(l.href, 'font'))
  images.forEach((i) => add(i.src || i['data-src'], 'image'))

  const origin = new URL(finalUrl).origin
  // Same-origin assets first: those are the ones the site owner controls.
  const ordered = [...candidates.entries()].sort(
    ([a], [b]) => Number(new URL(b).origin === origin) - Number(new URL(a).origin === origin),
  )
  const assetQueue = ordered.slice(0, MAX_ASSETS)
  const protocol = await negotiateProtocol(new URL(finalUrl), left(deadline, 4000))

  const analysis: PageAnalysis = {
    url: target.href,
    finalUrl,
    redirects,
    status: first.status,
    ttfbColdMs: Math.round(first.ttfbMs),
    ttfbWarmMs: [],
    totalMs: Math.round(first.totalMs),
    htmlBytes: first.bytes,
    compression: headers.get('content-encoding'),
    cacheControl: headers.get('cache-control') ?? '',
    setCookies,
    protocol,
    server: headers.get('server') ?? '',
    poweredBy: [headers.get('x-powered-by'), headers.get('x-aspnet-version'), headers.get('x-aspnetmvc-version')]
      .filter(Boolean)
      .join(', '),
    headers: headerObject(headers),
    counts: {
      stylesheets: stylesheets.length,
      scripts: externalScripts.length,
      renderBlockingScripts: renderBlocking.length,
      images: images.length,
      lazyImages: images.filter((i) => (i.loading ?? '').toLowerCase() === 'lazy').length,
      inlineScripts: scripts.filter((s) => !s.src).length,
      inlineStyles: (html.match(/<style\b/gi) ?? []).length,
    },
    assets: [],
    assetsTotalBytes: 0,
    assetsSkipped: Math.max(0, candidates.size - assetQueue.length),
  }
  return { analysis, html, assetQueue }
}

export async function fetchAsset(url: string, type: AssetInfo['type'], origin: string, timeoutMs: number): Promise<AssetInfo> {
  const r = await timedFetch(url, { readBody: 'discard', timeoutMs, maxBodyBytes: 20_000_000 })
  const cacheControl = r.headers.get('cache-control') ?? ''
  const contentType = r.headers.get('content-type') ?? ''
  return {
    url,
    type: type === 'image' || contentType.startsWith('image/') ? 'image' : type,
    status: r.status,
    bytes: r.bytes,
    ms: Math.round(r.totalMs),
    compressed: Boolean(r.headers.get('content-encoding')),
    cacheControl,
    maxAgeSec: maxAge(cacheControl),
    contentType,
    sameOrigin: new URL(url).origin === origin,
    error: r.error,
  }
}

// ---------- Umbraco ----------

export async function detectUmbraco(
  analysis: PageAnalysis,
  html: string,
  robots: Robots,
  limiter: RateLimiter,
  timeoutMs: number,
): Promise<UmbracoInfo> {
  const signals: string[] = []
  let score = 0
  const hit = (points: number, message: string) => {
    score += points
    signals.push(message)
  }

  if (/name=["']ufprt["']/i.test(html)) hit(3, 'Umbraco form route token (ufprt) in page')
  if (/\/umbraco\/(surface|api)\//i.test(html)) hit(3, 'Links to /umbraco/surface or /umbraco/api endpoints')
  if (/\/App_Plugins\//i.test(html)) hit(2, '/App_Plugins/ assets referenced')
  if (/umbraco-forms|UmbracoForms/i.test(html)) hit(2, 'Umbraco Forms markup')
  if (/\/media\/[a-z0-9]{8}\//i.test(html)) hit(2, 'Umbraco 8+ media paths (/media/xxxxxxxx/)')
  else if (/\/media\/\d{3,6}\//i.test(html)) hit(2, 'Umbraco 7-style media paths (/media/1234/)')
  if (/\/umbraco_client\//i.test(html)) hit(2, 'umbraco_client scripts (legacy Umbraco)')
  if (analysis.setCookies.some((c) => /^UMB/i.test(c))) hit(2, 'Umbraco cookie set on public page')
  if (/asp\.net/i.test(analysis.poweredBy)) hit(1, `ASP.NET header: ${analysis.poweredBy}`)
  if (/kestrel|microsoft-iis/i.test(analysis.server)) hit(1, `.NET web server: ${analysis.server}`)

  let backofficeExposed: boolean | null = null
  let probeBody = ''
  const origin = new URL(analysis.finalUrl).origin
  if (robots.isAllowed('/umbraco')) {
    await limiter.take()
    const r = await timedFetch(`${origin}/umbraco`, { redirect: 'manual', readBody: 'text', maxBodyBytes: 300_000, timeoutMs })
    probeBody = r.body ?? ''
    const loc = r.headers.get('location') ?? ''
    const looksUmbraco = /umbraco/i.test(probeBody) || /umbraco\/(login|backoffice)/i.test(loc) || /^\/?umbraco\/?$/i.test(loc)
    if ((r.status === 200 || (r.status >= 300 && r.status < 400)) && looksUmbraco) {
      backofficeExposed = true
      hit(4, `/umbraco backoffice responds publicly (HTTP ${r.status})`)
    } else if (r.status > 0) {
      backofficeExposed = false
    }
  } else {
    signals.push('Skipped /umbraco check (blocked by robots.txt)')
  }

  let versionHint: string | null = null
  if (/<umb-app|\/umbraco\/backoffice\/|@umbraco-cms/i.test(probeBody)) versionHint = 'Umbraco 14+ (new backoffice)'
  else if (/\/umbraco_client\/|\/umbraco\/lib\/|umbraco\.aspx/i.test(html + probeBody)) versionHint = 'Umbraco 7 or older (.NET Framework)'
  else if (/kestrel/i.test(analysis.server) && score >= 3) versionHint = 'Umbraco 9-13 (.NET Core)'
  else if (/x-aspnet-version|microsoft-iis/i.test(analysis.poweredBy + analysis.server) && score >= 3)
    versionHint = 'Possibly Umbraco 8 (.NET Framework)'

  const mediaImages = findTags(html, 'img')
    .map((i) => i.src || i['data-src'] || '')
    .filter((s) => /\/media\//i.test(s))
  const resized = (s: string) => /[?&](width|height|w|h|rmode|mode|crop|ranges|anchor)=/i.test(s)
  const modern = (s: string) => /[?&]format=(webp|avif)|\.(webp|avif)(\?|$)/i.test(s)

  const detected = score >= 3
  return {
    detected,
    confidence: score >= 6 ? 'high' : score >= 3 ? 'medium' : score > 0 ? 'low' : 'none',
    signals,
    backofficeExposed,
    versionHint,
    mediaImages: mediaImages.length,
    mediaImagesWithoutResize: mediaImages.filter((s) => !resized(s)).length,
    mediaImagesWithoutModernFormat: mediaImages.filter((s) => !modern(s)).length,
  }
}

// ---------- Page discovery ----------

const SKIP_EXT = /\.(jpe?g|png|gif|webp|avif|svg|ico|pdf|docx?|xlsx?|pptx?|zip|mp4|mp3|css|js|xml|txt|json)$/i

export async function discoverPages(
  analysis: PageAnalysis,
  html: string,
  robots: Robots,
  count: number,
  limiter: RateLimiter,
  deadline: number,
): Promise<{ pages: string[]; source: string }> {
  const start = new URL(analysis.finalUrl)
  const pages = new Set<string>([start.href])
  const accept = (raw: string) => {
    const u = resolve(raw, start.href)
    if (!u || u.origin !== start.origin) return
    u.hash = ''
    if (/^\/umbraco(\/|$)/i.test(u.pathname) || SKIP_EXT.test(u.pathname)) return
    if (!robots.isAllowed(u.pathname + u.search)) return
    if (/logout|login|signout|basket|cart|checkout|account/i.test(u.pathname)) return
    pages.add(u.href)
  }
  if (count <= 1) return { pages: [...pages], source: 'the address you entered' }

  // Prefer the sitemap: it lists real content pages.
  const sitemapUrls = robots.sitemaps.length ? robots.sitemaps.slice(0, 2) : [`${start.origin}/sitemap.xml`]
  let source = 'links on the page'
  for (const sm of sitemapUrls) {
    if (pages.size >= count * 3 || Date.now() > deadline - 1000) break
    await limiter.take()
    const r = await timedFetch(sm, { readBody: 'text', maxBodyBytes: 3_000_000, timeoutMs: left(deadline) })
    if (r.status !== 200 || !r.body) continue
    let locs = [...r.body.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => decodeEntities(m[1]!))
    if (/<sitemapindex/i.test(r.body) && locs[0]) {
      await limiter.take()
      const child = await timedFetch(locs[0], { readBody: 'text', maxBodyBytes: 3_000_000, timeoutMs: left(deadline) })
      locs = child.body ? [...child.body.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => decodeEntities(m[1]!)) : []
    }
    const before = pages.size
    locs.slice(0, 500).forEach(accept)
    if (pages.size > before) source = 'the sitemap'
  }
  if (pages.size < count) findTags(html, 'a').forEach((a) => accept(a.href ?? ''))

  return { pages: spread([...pages], count), source }
}

/** Pick pages from across the list rather than just the first few, so different templates get covered. */
function spread(all: string[], count: number): string[] {
  if (all.length <= count) return all
  const [first, ...rest] = all
  const picked = [first!]
  const step = rest.length / (count - 1)
  for (let i = 0; i < count - 1; i++) picked.push(rest[Math.floor(i * step)]!)
  return picked
}
