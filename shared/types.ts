// Types shared by the Node test server and the Vue dashboard.

export type TestMode = 'performance' | 'load' | 'stress'

export interface TestConfig {
  url: string
  mode: TestMode
  /** Load: concurrent users. Stress: the most users the test may reach. */
  virtualUsers: number
  /** Load: how long to hold full load. Stress: how long each step lasts. */
  durationSec: number
  rampUpSec: number
  thinkTimeMs: number
  /** Ceiling on requests per second across all users. */
  maxRps: number
  /** How many pages of the site to spread the load across. */
  pagesToTest: number
  stressStartUsers: number
  stressStepUsers: number
  permissionConfirmed: boolean
}

export interface Limits {
  maxUsers: number
  maxDurationSec: number
  maxRps: number
  maxPages: number
  maxTotalRequests: number
  /** Hard ceiling on how long the traffic phase may run, whatever the settings. */
  maxTotalSec: number
  stressAllowed: boolean
}

export interface SessionInfo {
  /** True when running on Netlify (or another public host) rather than on your own machine. */
  hosted: boolean
  authRequired: boolean
  authenticated: boolean
}

export interface VerificationInfo {
  host: string
  token: string
  fileUrl: string
  verified: boolean
  reason: string
  limits: Limits
}

export type Severity = 'high' | 'medium' | 'low' | 'info'
export type Category = 'server' | 'caching' | 'assets' | 'umbraco' | 'load' | 'security'

export interface Finding {
  id: string
  severity: Severity
  category: Category
  title: string
  detail: string
  recommendation: string
  evidence?: string[]
}

export interface AssetInfo {
  url: string
  type: 'css' | 'js' | 'image' | 'font' | 'other'
  status: number
  bytes: number
  ms: number
  compressed: boolean
  cacheControl: string
  maxAgeSec: number | null
  contentType: string
  sameOrigin: boolean
  error?: string
}

export interface PageAnalysis {
  url: string
  finalUrl: string
  redirects: { url: string; status: number }[]
  status: number
  ttfbColdMs: number
  ttfbWarmMs: number[]
  totalMs: number
  htmlBytes: number
  compression: string | null
  cacheControl: string
  setCookies: string[]
  protocol: string
  server: string
  poweredBy: string
  headers: Record<string, string>
  counts: {
    stylesheets: number
    scripts: number
    renderBlockingScripts: number
    images: number
    lazyImages: number
    inlineScripts: number
    inlineStyles: number
  }
  assets: AssetInfo[]
  assetsTotalBytes: number
  assetsSkipped: number
}

export interface UmbracoInfo {
  detected: boolean
  confidence: 'none' | 'low' | 'medium' | 'high'
  signals: string[]
  backofficeExposed: boolean | null
  versionHint: string | null
  mediaImages: number
  mediaImagesWithoutResize: number
  mediaImagesWithoutModernFormat: number
}

export interface TimelinePoint {
  second: number
  activeUsers: number
  requests: number
  errors: number
  avgMs: number
  p50Ms: number
  p95Ms: number
  bytes: number
}

export interface LatencyStats {
  count: number
  min: number
  avg: number
  p50: number
  p90: number
  p95: number
  p99: number
  max: number
}

export interface PageStats {
  url: string
  requests: number
  errors: number
  avgMs: number
  p95Ms: number
  avgBytes: number
}

export interface StressStep {
  users: number
  requests: number
  rps: number
  errorRate: number
  p50Ms: number
  p95Ms: number
  healthy: boolean
}

export interface LoadResults {
  startedAt: string
  durationSec: number
  totalRequests: number
  totalErrors: number
  errorRate: number
  rps: number
  peakUsers: number
  totalBytes: number
  latency: LatencyStats
  ttfb: LatencyStats
  statusCodes: Record<string, number>
  errorKinds: Record<string, number>
  histogram: { fromMs: number; toMs: number; count: number }[]
  timeline: TimelinePoint[]
  pages: PageStats[]
  stressSteps: StressStep[]
  breakingPoint: StressStep | null
  stoppedEarly: boolean
  stopReason: string | null
}

export interface SafetyNote {
  level: 'info' | 'warn' | 'stop'
  message: string
}

export interface TestReport {
  id: string
  config: TestConfig
  effectiveConfig: TestConfig
  verified: boolean
  limits: Limits
  analysis: PageAnalysis | null
  umbraco: UmbracoInfo | null
  pages: string[]
  load: LoadResults | null
  findings: Finding[]
  score: number
  grade: string
  safety: SafetyNote[]
  finishedAt: string
}

export type Phase = 'preflight' | 'analysis' | 'discovery' | 'load' | 'report' | 'done' | 'failed'

export type TestEvent =
  | { type: 'phase'; phase: Phase; message: string }
  | { type: 'safety'; note: SafetyNote }
  | { type: 'analysis'; analysis: PageAnalysis; umbraco: UmbracoInfo }
  | { type: 'pages'; pages: string[] }
  | { type: 'tick'; point: TimelinePoint; totalRequests: number; totalErrors: number; elapsedSec: number; plannedSec: number }
  | { type: 'complete'; report: TestReport }
  | { type: 'error'; message: string }

export interface EventsPage {
  events: TestEvent[]
  done: boolean
}
