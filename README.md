# Site Load Tester

Load, performance and stress testing for websites, with built-in safety limits and Umbraco-specific checks.
Enter an address, pick a test type, press **Go**, and watch the results fill a dashboard.

It runs on your own machine only. The test engine listens on `127.0.0.1`, so nobody else on the network can use it.

## Requirements

- **Node.js 22.18 or newer** (or 24.12+). The engine is TypeScript that Node runs directly, which needs these versions.
  Check with `node -v`.
- Git, to get the code from GitHub.

## Setting up on a new machine

```sh
git clone https://github.com/YOUR-NAME/load-tester.git
cd load-tester
npm install
```

## Running it

```sh
npm run build
npm start          # open http://localhost:3001
```

Or, while changing the code:

```sh
npm run dev        # dashboard on http://localhost:5173, reloads as you edit
```

`npm test` runs the safety and engine tests against a fake local site (nothing external is contacted).

### On a work network

- **Proxy:** if your company sends web traffic through a proxy, Node won't use it automatically. Set it before starting:
  `HTTPS_PROXY=http://proxy.example:8080 NODE_USE_ENV_PROXY=1 npm start` (Node 24+), or ask IT for the address.
- **Certificate errors** (`UNABLE_TO_GET_ISSUER_CERT_LOCALLY` or similar) usually mean the network inspects HTTPS traffic.
  Start with `NODE_OPTIONS=--use-system-ca npm start` so Node trusts the same certificates as your browser.
- **Firewalls and rate limits:** let whoever runs the site, its CDN or its firewall know before a load or stress test.
  Otherwise the traffic may be blocked partway through, or set off alerts. Requests come from your machine's (or office's) IP address.

## Test types

| Type | What it does |
|---|---|
| **Quick check** | One visitor. Measures time to first byte (first and repeat visits), redirects, compression, caching headers, cookies, protocol, and every CSS/JS/image/font file (up to 40). About 20–50 requests. |
| **Load test** | Several simulated users browse a set of pages (taken from the sitemap, or links on the page) for a fixed time, with a ramp-up. |
| **Stress test** | Adds users in steps. When response times triple or errors pass 5%, it records the breaking point and stops. |

## Safety

- **Gentle defaults:** the dashboard starts at 5 users and 5 requests/second. You have to deliberately turn it up.
- **Hard limits:** at most 200 users, 200 requests/second, 50 pages, 100,000 requests, and 30 minutes of traffic, whatever the settings say.
- **Global request-rate cap**, not just a user count, so adding users can never exceed the requests/second you set.
- **Automatic stop** when more than 25% of recent requests fail, response times rise more than 10× above normal, or the
  site returns `429` or `503` with `Retry-After`. Stress tests stop at the breaking point instead of pushing further.
- **Closing the dashboard stops the test** (within 15 seconds), so nothing runs unattended.
- **GET requests only** to public pages. No forms, logins or carts. Pages excluded by robots.txt aren't used, and `/umbraco` pages are never load tested.
- **One test at a time.**
- Every request identifies itself: `User-Agent: SafeLoadTester/1.0` and `X-Load-Test: SafeLoadTester`. Site owners
  can recognise the traffic, and you can exclude it from analytics or firewall rules.
- You confirm you have permission before each test.

## Umbraco checks

When Umbraco is detected (form tokens, `/App_Plugins/`, media paths, cookies, `/umbraco` login), the report adds:

- version hint (7 or older / 8 / 9–13 / 14+)
- media images served at original size, or not as WebP/AVIF (with `GetCropUrl` / ImageSharp fixes)
- backoffice reachable publicly at `/umbraco`
- Umbraco-specific advice for slow responses, caching, cookies (ARRAffinity, anti-forgery in layouts), compression and static file caching

## Layout

```
server/            Test engine (TypeScript run directly by Node)
  index.ts         local server: API, live event stream, and the built dashboard
  test-run.ts      runs one test: checks, page analysis, traffic, report
  runner.ts        virtual users, rate limiting, circuit breaker, stress steps
  analyzer.ts      single-page analysis, Umbraco detection, page discovery
  report.ts        findings, recommendations and score
  safety.ts        limits and robots.txt
shared/types.ts    types shared by server and dashboard
src/               Vue dashboard (config panel, widgets, SVG charts)
```
