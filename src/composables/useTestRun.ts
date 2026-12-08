import { reactive } from 'vue'
import type { PageAnalysis, Phase, SafetyNote, TestConfig, TestEvent, TestReport, TimelinePoint, UmbracoInfo } from '../../shared/types.ts'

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
  /** Bumped on every start/reset so a late response from an old run is ignored. */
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

  let source: EventSource | null = null

  async function start(config: TestConfig) {
    const myRun = ++run
    source?.close()
    Object.assign(state, initial(), { status: 'running', phaseMessage: 'Starting…' })
    try {
      const res = await fetch('/api/tests', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(config),
      })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error ?? `Server error ${res.status}`)
      if (myRun !== run) return
      state.testId = body.id
      // Live progress. Closing the page closes this stream, and the server then stops the test.
      source = new EventSource(`/api/tests/${body.id}/events`)
      source.onmessage = (m) => {
        const e = JSON.parse(m.data) as TestEvent
        handle(e)
        if (e.type === 'phase' && (e.phase === 'done' || e.phase === 'failed')) {
          source?.close()
          source = null
        }
      }
      source.onerror = () => {
        if (state.status === 'running' && source?.readyState === EventSource.CLOSED) {
          state.status = 'failed'
          state.error = 'Lost connection to the test server. Is it still running?'
        }
      }
    } catch (err) {
      if (myRun !== run) return
      state.status = 'failed'
      state.error = err instanceof Error ? err.message : String(err)
    }
  }

  async function stop() {
    if (state.testId) await fetch(`/api/tests/${state.testId}/stop`, { method: 'POST' })
  }

  function reset() {
    run++
    source?.close()
    source = null
    Object.assign(state, initial())
  }

  return { state, start, stop, reset }
}
