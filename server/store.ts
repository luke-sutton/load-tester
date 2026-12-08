import type { Job } from './job.ts'

export interface ActiveTest {
  id: string
  touchedAt: number
}

/** Where test progress lives between steps: memory locally, Netlify Blobs when hosted. */
export interface Store {
  getJob(id: string): Promise<Job | null>
  saveJob(job: Job): Promise<void>
  getActive(): Promise<ActiveTest | null>
  setActive(value: ActiveTest | null): Promise<void>
  getLastRun(host: string): Promise<number | null>
  setLastRun(host: string, at: number): Promise<void>
  requestStop(id: string): Promise<void>
  isStopRequested(id: string): Promise<boolean>
  /** Remove finished tests older than a day. */
  cleanup(): Promise<void>
}

const DAY = 24 * 3600 * 1000

/** Test ids start with their creation time, so old ones can be cleaned up without reading them. */
export function jobAge(id: string): number {
  const t = Number(id.split('-')[0])
  return Number.isFinite(t) ? Date.now() - t : 0
}

export class MemoryStore implements Store {
  // Stored as JSON so local runs catch anything that wouldn't survive being saved to Blobs.
  private jobs = new Map<string, string>()
  private active: ActiveTest | null = null
  private lastRun = new Map<string, number>()
  private stops = new Set<string>()

  async getJob(id: string) {
    const raw = this.jobs.get(id)
    return raw ? (JSON.parse(raw) as Job) : null
  }
  async saveJob(job: Job) {
    this.jobs.set(job.id, JSON.stringify(job))
  }
  async getActive() {
    return this.active
  }
  async setActive(value: ActiveTest | null) {
    this.active = value
  }
  async getLastRun(host: string) {
    return this.lastRun.get(host) ?? null
  }
  async setLastRun(host: string, at: number) {
    this.lastRun.set(host, at)
  }
  async requestStop(id: string) {
    this.stops.add(id)
  }
  async isStopRequested(id: string) {
    return this.stops.has(id)
  }
  async cleanup() {
    for (const id of this.jobs.keys())
      if (jobAge(id) > DAY) {
        this.jobs.delete(id)
        this.stops.delete(id)
      }
  }
}

export { DAY }
