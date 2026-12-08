import type { Finding, LoadResults, PageAnalysis, Severity, UmbracoInfo } from '../shared/types.ts'

const WEEK = 7 * 24 * 3600
const kb = (b: number) => `${Math.round(b / 1024)} KB`
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? s[Math.floor(s.length / 2)]! : 0
}
const shortUrl = (u: string) => {
  try {
    const x = new URL(u)
    return x.pathname + x.search
  } catch {
    return u
  }
}

export function buildFindings(a: PageAnalysis | null, u: UmbracoInfo | null, load: LoadResults | null): Finding[] {
  const f: Finding[] = []
  const umb = Boolean(u?.detected)
  const add = (x: Finding) => f.push(x)

  if (a) {
    // ----- Server response -----
    const warm = a.ttfbWarmMs.length ? median(a.ttfbWarmMs) : a.ttfbColdMs
    if (warm > 400) {
      add({
        id: 'slow-ttfb',
        severity: warm > 800 ? 'high' : 'medium',
        category: 'server',
        title: `Slow server response (${warm} ms to first byte)`,
        detail:
          'Time to first byte is how long the server takes to build the page before sending anything. Under 200 ms is good; above 600 ms visitors notice.',
        recommendation: umb
          ? 'Profile a slow page with Umbraco\'s MiniProfiler (add ?umbDebug=true with debug mode on, in a non-production environment). Usual causes: content queries such as Descendants() or DescendantsOrSelf() across the whole tree in views (use Examine or a direct path instead), heavy partials that could be wrapped in Html.CachedPartialAsync or the <cache> tag helper, and calls to external APIs or the database during rendering. Also check that ModelsBuilder is not in InMemoryAuto mode in production.'
          : 'Profile the slowest server-side work on this page: database queries, external API calls and template rendering. Add output or fragment caching for parts that rarely change.',
        evidence: [`Cold: ${a.ttfbColdMs} ms`, `Warm: ${a.ttfbWarmMs.join(', ')} ms`],
      })
    }
    if (a.ttfbColdMs > 1000 && a.ttfbColdMs > warm * 3) {
      add({
        id: 'cold-start',
        severity: 'medium',
        category: 'server',
        title: 'First request is much slower than repeat requests',
        detail: `The first request took ${a.ttfbColdMs} ms, against ${warm} ms afterwards. Something is being warmed up or cached on the first hit.`,
        recommendation: umb
          ? 'If the app restarts or idles out, turn on "Always On" (Azure App Service) or disable the IIS idle timeout, and add an application warm-up. Umbraco also rebuilds caches after deployments, so warm key pages after each release.'
          : 'Keep the application warm (disable idle timeouts, add a warm-up step after deployment) and check for caches that expire too quickly.',
      })
    }
    if (a.redirects.length) {
      add({
        id: 'redirects',
        severity: a.redirects.length > 1 ? 'medium' : 'low',
        category: 'server',
        title: `${a.redirects.length} redirect${a.redirects.length > 1 ? 's' : ''} before the page loads`,
        detail: 'Every redirect costs a full round trip before the browser can start loading the page.',
        recommendation:
          'Link directly to the final address and collapse http→https and www/non-www into one redirect.' +
          (umb ? ' In Umbraco, check the domains set on the root node ("Culture and Hostnames") match the canonical address.' : ''),
        evidence: [...a.redirects.map((r) => `${r.status} ${r.url}`), `→ ${a.finalUrl}`],
      })
    }
    if (!a.compression && a.htmlBytes > 10_000) {
      add({
        id: 'html-uncompressed',
        severity: 'high',
        category: 'server',
        title: 'HTML is not compressed',
        detail: `The page HTML (${kb(a.htmlBytes)}) is sent without gzip or Brotli. Compression usually makes it 70–85% smaller.`,
        recommendation: umb
          ? 'Enable response compression: in IIS turn on dynamic compression; in .NET Core Umbraco (9+) add app.UseResponseCompression() in Program.cs, or compress at your CDN.'
          : 'Enable gzip or Brotli compression on the web server or CDN for text responses.',
      })
    }
    if (a.htmlBytes > 150_000) {
      add({
        id: 'html-size',
        severity: a.htmlBytes > 300_000 ? 'high' : 'medium',
        category: 'server',
        title: `Large HTML document (${kb(a.htmlBytes)})`,
        detail: 'Big HTML takes longer to generate, send and parse.',
        recommendation: umb
          ? 'Look for inlined SVGs, large Block List / Nested Content output, mega-menus rendering the whole site tree, or JSON embedded in the page. Render menus a level or two deep, and cache them.'
          : 'Look for inlined SVGs or data, very large menus, and content that could be loaded on demand.',
      })
    }
    if (a.protocol === 'HTTP/1.1' || a.protocol.includes('no TLS')) {
      add({
        id: 'http1',
        severity: 'low',
        category: 'server',
        title: `Served over ${a.protocol}`,
        detail: 'HTTP/2 loads many files over one connection at once, which helps pages with lots of CSS, JS and images.',
        recommendation: 'Enable HTTPS with HTTP/2 (or HTTP/3) on the server or put a CDN in front of the site.',
      })
    }

    // ----- Caching -----
    const cc = a.cacheControl.toLowerCase()
    const pageCacheable = cc && !/no-store|no-cache|private/.test(cc) && (Number(cc.match(/(?:s-)?max-age=(\d+)/)?.[1]) || 0) > 0
    if (!pageCacheable) {
      add({
        id: 'html-not-cacheable',
        severity: 'medium',
        category: 'caching',
        title: 'Pages cannot be cached by a CDN or proxy',
        detail: `The page is sent with Cache-Control: "${a.cacheControl || '(none)'}", so every visit has to be built by the server.`,
        recommendation: umb
          ? 'For public pages, send a short shared cache lifetime (for example Cache-Control: public, s-maxage=60) and put a CDN in front, purging on publish (Umbraco Cloud and Cloudflare/Azure Front Door integrations can do this). In Umbraco 10+ you can also use ASP.NET Core output caching for anonymous requests.'
          : 'For public pages, allow shared caching for a short time (e.g. Cache-Control: public, s-maxage=60) and use a CDN.',
      })
    }
    if (a.setCookies.length) {
      const hints: string[] = []
      for (const c of a.setCookies) {
        if (/^ARRAffinity/i.test(c)) hints.push(`${c}: Azure session affinity. Turn off "Session affinity" in App Service if the site is stateless.`)
        else if (/SessionId/i.test(c)) hints.push(`${c}: server sessions are started for anonymous visitors.`)
        else if (/Antiforgery|RequestVerificationToken/i.test(c)) hints.push(`${c}: an anti-forgery token is created on every page, usually from a form in the shared layout.`)
        else hints.push(c)
      }
      add({
        id: 'cookies-on-public-page',
        severity: 'medium',
        category: 'caching',
        title: `Cookies set on a public page (${a.setCookies.length})`,
        detail: 'Most CDNs and proxies will not cache a response that sets cookies, so these pages always hit the server.',
        recommendation:
          'Only set cookies where they are needed (e.g. on pages with forms, or after login), so public pages can be cached.' +
          (umb ? ' Render Umbraco Forms or other anti-forgery forms only on the pages that use them, not in the master layout.' : ''),
        evidence: hints,
      })
    }

    const staticAssets = a.assets.filter((x) => x.sameOrigin && x.status === 200)
    const shortCache = staticAssets.filter((x) => (x.maxAgeSec ?? 0) < WEEK || /no-cache|no-store/i.test(x.cacheControl))
    if (shortCache.length) {
      add({
        id: 'static-cache',
        severity: shortCache.length > 5 ? 'medium' : 'low',
        category: 'caching',
        title: `${shortCache.length} static file${shortCache.length > 1 ? 's' : ''} with short or no browser caching`,
        detail: 'CSS, JavaScript, fonts and images that rarely change should be cached by browsers for a long time, so repeat visits are almost instant.',
        recommendation: umb
          ? 'Serve /css, /scripts, /media and /App_Plugins with Cache-Control: public, max-age=31536000 and add a version to the URL (Umbraco adds ?v= to media; Smidge or your build tool can fingerprint CSS/JS). In .NET Core use StaticFileOptions.OnPrepareResponse; in IIS use clientCache in web.config.'
          : 'Serve versioned static files with Cache-Control: public, max-age=31536000, immutable.',
        evidence: shortCache.slice(0, 8).map((x) => `${shortUrl(x.url)}: ${x.cacheControl || 'no Cache-Control'}`),
      })
    }
    const textUncompressed = a.assets.filter(
      (x) => x.status === 200 && !x.compressed && x.bytes > 2000 && /css|javascript|svg|json|text\//i.test(x.contentType),
    )
    if (textUncompressed.length) {
      add({
        id: 'assets-uncompressed',
        severity: 'medium',
        category: 'assets',
        title: `${textUncompressed.length} text file${textUncompressed.length > 1 ? 's' : ''} sent without compression`,
        detail: 'CSS, JavaScript and SVG compress very well; sending them uncompressed wastes bandwidth.',
        recommendation: 'Enable static compression (gzip/Brotli) for CSS, JS and SVG on the server or CDN.',
        evidence: textUncompressed.slice(0, 8).map((x) => `${shortUrl(x.url)} (${kb(x.bytes)})`),
      })
    }

    // ----- Page weight -----
    const total = a.htmlBytes + a.assetsTotalBytes
    if (total > 1_500_000) {
      add({
        id: 'page-weight',
        severity: total > 3_000_000 ? 'high' : 'medium',
        category: 'assets',
        title: `Heavy page (${(total / 1_048_576).toFixed(1)} MB)`,
        detail: 'Total download for the HTML plus the files it references. On mobile data this is slow and costly.',
        recommendation: 'Start with the largest files listed in the Assets panel: usually images and JavaScript.',
      })
    }
    const bigImages = a.assets.filter((x) => x.type === 'image' && x.bytes > 300_000)
    if (bigImages.length) {
      add({
        id: 'big-images',
        severity: 'medium',
        category: 'assets',
        title: `${bigImages.length} image${bigImages.length > 1 ? 's' : ''} over 300 KB`,
        detail: 'Large images are the most common cause of slow, heavy pages.',
        recommendation: umb
          ? 'Request images at the size they are shown using Umbraco\'s ImageSharp parameters, e.g. Url.GetCropUrl(image, width: 800, furtherOptions: "&format=webp&quality=80"), and use srcset for different screen sizes.'
          : 'Resize images to the size they are displayed, serve WebP/AVIF and use srcset.',
        evidence: bigImages.slice(0, 8).map((x) => `${shortUrl(x.url)} (${kb(x.bytes)})`),
      })
    }
    const fileCount = a.counts.stylesheets + a.counts.scripts
    if (fileCount > 12) {
      add({
        id: 'many-files',
        severity: 'low',
        category: 'assets',
        title: `${a.counts.stylesheets} stylesheets and ${a.counts.scripts} scripts`,
        detail: 'Many separate CSS and JS files add request overhead, especially without HTTP/2.',
        recommendation: umb
          ? 'Bundle and minify with your front-end build (Vite/webpack) or Umbraco\'s Smidge bundling, and remove scripts not used on this page.'
          : 'Bundle and minify CSS and JS, and drop unused files.',
      })
    }
    if (a.counts.renderBlockingScripts > 0) {
      add({
        id: 'render-blocking',
        severity: a.counts.renderBlockingScripts > 2 ? 'medium' : 'low',
        category: 'assets',
        title: `${a.counts.renderBlockingScripts} render-blocking script${a.counts.renderBlockingScripts > 1 ? 's' : ''} in <head>`,
        detail: 'Scripts in the head without defer or async stop the browser from showing the page until they download and run.',
        recommendation: 'Add defer to scripts in the head, or move them to the end of the body.',
      })
    }
    if (a.counts.images > 6 && a.counts.lazyImages < a.counts.images / 4) {
      add({
        id: 'lazy-images',
        severity: 'low',
        category: 'assets',
        title: `Only ${a.counts.lazyImages} of ${a.counts.images} images load lazily`,
        detail: 'Images below the fold are downloaded straight away, competing with what the visitor sees first.',
        recommendation: 'Add loading="lazy" to images that are not in the first screenful.',
      })
    }
    const broken = a.assets.filter((x) => x.status >= 400 || x.status === 0)
    if (broken.length) {
      add({
        id: 'broken-assets',
        severity: 'medium',
        category: 'assets',
        title: `${broken.length} referenced file${broken.length > 1 ? 's' : ''} failed to load`,
        detail: 'Missing files waste a request and can hide styling or functionality.',
        recommendation: 'Fix or remove the references.',
        evidence: broken.slice(0, 8).map((x) => `${x.status || x.error} ${shortUrl(x.url)}`),
      })
    }
    if (a.poweredBy) {
      add({
        id: 'version-headers',
        severity: 'low',
        category: 'security',
        title: 'Server reveals framework details',
        detail: `Response headers include "${a.poweredBy}". This helps attackers target known vulnerabilities.`,
        recommendation:
          'Remove X-Powered-By and X-AspNet-Version (web.config: <httpRuntime enableVersionHeader="false" /> and remove X-Powered-By under customHeaders; Kestrel: AddServerHeader = false).',
      })
    }
  }

  // ----- Umbraco -----
  if (u?.detected) {
    add({
      id: 'umbraco-detected',
      severity: 'info',
      category: 'umbraco',
      title: `Umbraco detected (${u.confidence} confidence)${u.versionHint ? `: ${u.versionHint}` : ''}`,
      detail: 'Umbraco-specific advice has been added to the recommendations.',
      recommendation: 'No action needed.',
      evidence: u.signals,
    })
    if (u.versionHint?.includes('7 or older') || u.versionHint?.includes('Umbraco 8')) {
      add({
        id: 'umbraco-legacy',
        severity: 'medium',
        category: 'umbraco',
        title: 'Running an older Umbraco on .NET Framework',
        detail: 'Umbraco 7 and 8 are end-of-life. Current versions run on modern .NET, which is substantially faster and still receives security fixes.',
        recommendation: 'Plan an upgrade to the current Umbraco LTS release.',
      })
    }
    if (u.mediaImagesWithoutResize > 0) {
      add({
        id: 'umbraco-media-resize',
        severity: u.mediaImagesWithoutResize > 3 ? 'medium' : 'low',
        category: 'umbraco',
        title: `${u.mediaImagesWithoutResize} of ${u.mediaImages} media images are served at original size`,
        detail: 'Editors often upload photos straight from a camera. Without resize parameters, the full original file is sent.',
        recommendation:
          'Use Url.GetCropUrl() or ImageSharp query parameters (?width=800&format=webp) for every media image, and define image crops on the Image Cropper data type.',
      })
    }
    if (u.mediaImages > 0 && u.mediaImagesWithoutModernFormat === u.mediaImages) {
      add({
        id: 'umbraco-media-format',
        severity: 'low',
        category: 'umbraco',
        title: 'Media images are not served as WebP or AVIF',
        detail: 'Modern formats are usually 25–50% smaller than JPEG/PNG at the same quality.',
        recommendation: 'Add &format=webp (ImageSharp, built into Umbraco 9+) to media URLs.',
      })
    }
    if (u.backofficeExposed) {
      add({
        id: 'umbraco-backoffice',
        severity: 'medium',
        category: 'security',
        title: 'Umbraco backoffice is publicly reachable',
        detail: 'The /umbraco login responds on the public site, so anyone can attempt to log in.',
        recommendation:
          'Restrict /umbraco by IP (IIS IP restrictions, Azure access restrictions or CDN/WAF rules), or host the backoffice on a separate, private hostname. Make sure two-factor authentication is on for editors.',
      })
    }
  }

  // ----- Under load -----
  if (load && load.totalRequests > 0) {
    const baseline = a ? Math.max(1, a.ttfbWarmMs.length ? median(a.ttfbWarmMs) : a.ttfbColdMs) : 0
    const loaded = load.latency.p95
    if (baseline && loaded > baseline * 1.5 && loaded - baseline > 200) {
      const ratio = loaded / baseline
      add({
        id: 'degrades-under-load',
        severity: ratio > 3 ? 'high' : 'medium',
        category: 'load',
        title: `Responses are ${ratio.toFixed(1)}× slower under load`,
        detail: `p95 response time rose from about ${baseline} ms with one visitor to ${loaded} ms with ${load.peakUsers} users. The server is running out of capacity (CPU, database connections or thread pool).`,
        recommendation: umb
          ? 'Cache rendered output (CDN or output caching) so most visits never reach Umbraco, cache expensive partials, and check the database (slow queries, DTU/CPU limits in Azure SQL). Check the hosting plan\'s CPU while the test runs.'
          : 'Add caching so fewer requests do full server work, then check CPU, memory and database while under load.',
      })
    }
    if (load.errorRate > 0.01) {
      add({
        id: 'errors-under-load',
        severity: 'high',
        category: 'load',
        title: `${(load.errorRate * 100).toFixed(1)}% of requests failed under load`,
        detail: 'Visitors would have seen errors or timeouts.',
        recommendation: 'Check the server error logs (Umbraco logs live in umbraco/Logs) for the time of the test.',
        evidence: Object.entries(load.statusCodes)
          .filter(([k]) => k === 'Network error' || Number(k) >= 400)
          .map(([k, v]) => `${k}: ${v}`),
      })
    }
    const pageP95 = load.pages.filter((p) => p.requests >= 3).map((p) => p.p95Ms)
    const mid = median(pageP95)
    const slowPages = load.pages.filter((p) => p.requests >= 3 && p.p95Ms > mid * 2 && p.p95Ms - mid > 300)
    if (slowPages.length && pageP95.length > 2) {
      add({
        id: 'slow-pages',
        severity: 'medium',
        category: 'load',
        title: `${slowPages.length} page${slowPages.length > 1 ? 's are' : ' is'} much slower than the rest`,
        detail: `Most pages respond in about ${mid} ms (p95), but these take more than twice as long.`,
        recommendation: umb
          ? 'Those pages likely use a template with heavier queries or partials. Profile them with MiniProfiler and cache the expensive parts.'
          : 'Profile these pages specifically; they share less of the fast path.',
        evidence: slowPages.map((p) => `${shortUrl(p.url)}: p95 ${p.p95Ms} ms`),
      })
    }
    if (load.breakingPoint) {
      add({
        id: 'breaking-point',
        severity: 'high',
        category: 'load',
        title: `Performance breaks down at about ${load.breakingPoint.users} concurrent users`,
        detail: `At that step p95 reached ${load.breakingPoint.p95Ms} ms with ${(load.breakingPoint.errorRate * 100).toFixed(1)}% errors.`,
        recommendation: 'Compare this with your expected peak traffic. Caching and CDN offload usually raise this point the most, ahead of scaling up hardware.',
      })
    } else if (load.stressSteps.length) {
      const last = load.stressSteps[load.stressSteps.length - 1]!
      add({
        id: 'stress-passed',
        severity: 'info',
        category: 'load',
        title: `Handled ${last.users} concurrent users without breaking`,
        detail: `p95 ${last.p95Ms} ms at ${last.rps} requests/second on the final step.`,
        recommendation: 'Raise the user limit (and requests/second ceiling) to find the actual limit.',
      })
    }
  }

  const order: Record<Severity, number> = { high: 0, medium: 1, low: 2, info: 3 }
  return f.sort((x, y) => order[x.severity] - order[y.severity])
}

export function score(findings: Finding[]): { score: number; grade: string } {
  const cost: Record<Severity, number> = { high: 15, medium: 7, low: 3, info: 0 }
  const s = Math.max(0, 100 - findings.reduce((n, x) => n + cost[x.severity], 0))
  const grade = s >= 90 ? 'A' : s >= 75 ? 'B' : s >= 60 ? 'C' : s >= 45 ? 'D' : 'E'
  return { score: s, grade }
}
