# Site Load Tester

Load, performance and stress testing for websites, with built-in safety limits and Umbraco-specific checks.
Enter an address, pick a test type, press **Go**, and watch the results fill a dashboard.

## Running it

```sh
npm install
npm run dev        # dashboard on http://localhost:5173 (Vite) + test engine on 127.0.0.1:3001
```

Or as a single process:

```sh
npm run build
npm start          # dashboard and engine on http://localhost:3001
```

`npm test` runs the safety and engine tests (they use a fake local site; nothing external is contacted).

## Test types

| Type | What it does |
|---|---|
| **Quick check** | One visitor. Measures time to first byte (first and repeat visits), redirects, compression, caching headers, cookies, protocol, and every CSS/JS/image/font file (up to 40). |
| **Load test** | Several simulated users browse a set of pages (taken from the sitemap, or links on the page) for a fixed time, with a ramp-up. |
| **Stress test** | Adds users in steps. When response times triple or errors pass 5%, it records the breaking point and stops. Verified sites only. |

## Safety

The tool is built not to harm the sites it tests:

- **Light limits by default**: 10 users, 5 requests/second, 60 seconds, 400 requests at most.
- **Ownership verification** unlocks higher limits (200 users, 200 req/s, 10 minutes) and stress testing. Put the token the app shows you in
  `https://your-site/.well-known/load-tester-verification.txt`. Tokens are unique to your install (secret kept in `.load-tester/`, which is git-ignored).
  `localhost` counts as verified.
- **robots.txt is honoured**: disallowed addresses are not tested (unless verified), disallowed pages are not used, and `Crawl-delay` lowers the request rate.
- **Global request-rate cap**, not just a user count, so adding users can never exceed the requests/second you set.
- **Automatic stop** when more than 25% of recent requests fail, response times rise more than 10× above normal, or the site returns `429` or `503` with `Retry-After`.
- **60-second cool-down** between tests of the same unverified site, and one test at a time.
- **GET requests only** to public pages. No forms, logins, carts or `/umbraco` pages under load.
- Every request identifies itself: `User-Agent: SafeLoadTester/1.0` and `X-Load-Test: SafeLoadTester`, so site owners can recognise or filter the traffic.
- The engine listens on `127.0.0.1` only, so nobody else on your network can use it.

## Umbraco checks

When Umbraco is detected (form tokens, `/App_Plugins/`, media paths, cookies, `/umbraco` login), the report adds:

- version hint (7 or older / 8 / 9–13 / 14+)
- media images served at original size, or not as WebP/AVIF (with `GetCropUrl` / ImageSharp fixes)
- backoffice reachable publicly at `/umbraco`
- Umbraco-specific advice for slow responses, caching, cookies (ARRAffinity, anti-forgery in layouts), compression and static file caching

## Layout

```
server/          Node test engine (TypeScript run directly by Node)
  index.ts       HTTP API + live event stream + serves the built dashboard
  safety.ts      limits, verification, robots.txt
  analyzer.ts    single-page analysis, Umbraco detection, page discovery
  runner.ts      virtual users, rate limiting, circuit breaker, stress steps
  report.ts      findings, recommendations and score
shared/types.ts  types shared by server and dashboard
src/             Vue dashboard (config panel, widgets, SVG charts)
```
