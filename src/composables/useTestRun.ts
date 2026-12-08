import { reactive } from 'vue'
import { api, readError } from '../api.ts'
import type { EventsPage, PageAnalysis, Phase, SafetyNote, TestConfig, TestEvent, TestReport, TimelinePoint, UmbracoInfo } from '../../shared/types.ts'

export interface RunState {
  status: 'idle' | 'running' | 'done' | 'failed'
  testId: string | null
  phase: Phase | null
  phaseMessage: string
  safety: SafetyNote[]
  analysis: PageAnalysis | null
  umbraco: UmbracoInfo | null
  pages: string[]
  timeline: TimelinePoint[]
  totals: { requests: number; errors: number; elapsedSec: number; plannedSec: number }
  report: TestReport | null
  error: string | null
}

const initial = (): RunState => ({
  status: 'idle',
  testId: null,
  phase: null,
  phaseMessage: '',
  safety: [],
  analysis: null,
  umbraco: null,
  pages: [],
  timeline: [],
  totals: { requests: 0, errors: 0, elapsedSec: 0, plannedSec: 0 },
  report: null,
  error: null,
})

export function useTestRun() {
  const state = reactive<RunState>(initial())
  /** Bumped on every start/reset so an old step loop knows to quit. */
  let run = 0

  function handle(e: TestEvent) {
    switch (e.type) {
      case 'phase':
        state.phase = e.phase
        state.phaseMessage = e.message
        if (e.phase === 'done' || e.phase === 'failed') state.status = e.phase === 'done' ? 'done' : 'failed'
        break
      case 'safety':
        state.safety.push(e.note)
        break
      case 'analysis':
        state.analysis = e.analysis
        state.umbraco = e.umbraco
        break
      case 'pages':
        state.pages = e.pages
        break
      case 'tick':
        state.timeline.push(e.point)
        state.totals = { requests: e.totalRequests, errors: e.totalErrors, elapsedSec: e.elapsedSec, plannedSec: e.plannedSec }
        break
      case 'complete':
        state.report = e.report
        state.timeline = e.report.load?.timeline ?? state.timeline
        break
      case 'error':
        state.error = e.message
        break
    }
  }

  /**
   * The test advances one short step per request (a few seconds each), which keeps every
   * server call inside a serverless function's time limit. Closing the tab ends the test.
   */
  async function drive(id: string, myRun: number) {
    let after = 0
    let failures = 0
    while (myRun === run) {
      const res = await api(`/api/tests/${id}/step`, { after }).catch(() => null)
      if (myRun !== run) return
      if (!res || !res.ok) {
        // Ride out a brief network blip, but give up rather than retry forever.
        if (res && res.status !== 409 && res.status < 500) throw new Error(await readError(res))
        if (++failures > 5) throw new Error(res ? await readError(res) : 'Lost connection to the test server.')
        await new Promise((r) => setTimeout(r, 1500 * failures))
        continue
      }
      failures = 0
      const page = (await res.json()) as EventsPage
      page.events.forEach(handle)
      after += page.events.length
      if (page.done) {
        if (state.status === 'running') state.status = state.report ? 'done' : 'failed'
        return
      }
    }
  }

  async function start(config: TestConfig) {
    const myRun = ++run
    Object.assign(state, initial(), { status: 'running', phaseMessage: 'Starting…' })
    try {
      const res = await api('/api/tests', config)
      if (!res.ok) throw new Error(await readError(res))
      const { id } = (await res.json()) as { id: string }
      state.testId = id
      await drive(id, myRun)
    } catch (err) {
      if (myRun !== run) return
      state.status = 'failed'
      state.error = err instanceof Error ? err.message : String(err)
    }
  }

  async function stop() {
    if (state.testId) await api(`/api/tests/${state.testId}/stop`, {})
  }

  function reset() {
    run++
    Object.assign(state, initial())
  }

  return { state, start, stop, reset }
}
