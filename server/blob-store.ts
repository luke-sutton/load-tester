import { getStore } from '@netlify/blobs'
import type { Job } from './job.ts'
import { DAY, jobAge, type ActiveTest, type Store } from './store.ts'

/** Netlify Blobs storage. Strong consistency so each step sees what the previous one saved. */
export class BlobStore implements Store {
  private get blobs() {
    return getStore({ name: 'load-tester', consistency: 'strong' })
  }

  async getJob(id: string) {
    return (await this.blobs.get(`jobs/${id}`, { type: 'json' })) as Job | null
  }
  async saveJob(job: Job) {
    await this.blobs.setJSON(`jobs/${job.id}`, job)
  }
  async getActive() {
    return (await this.blobs.get('active', { type: 'json' })) as ActiveTest | null
  }
  async setActive(value: ActiveTest | null) {
    if (value) await this.blobs.setJSON('active', value)
    else await this.blobs.delete('active')
  }
  async getLastRun(host: string) {
    const v = (await this.blobs.get(`hosts/${encodeURIComponent(host)}`, { type: 'json' })) as { at: number } | null
    return v?.at ?? null
  }
  async setLastRun(host: string, at: number) {
    await this.blobs.setJSON(`hosts/${encodeURIComponent(host)}`, { at })
  }
  async requestStop(id: string) {
    await this.blobs.setJSON(`stop/${id}`, { at: Date.now() })
  }
  async isStopRequested(id: string) {
    return (await this.blobs.get(`stop/${id}`)) !== null
  }
  async cleanup() {
    for (const prefix of ['jobs/', 'stop/']) {
      const { blobs } = await this.blobs.list({ prefix })
      for (const b of blobs) {
        if (jobAge(b.key.slice(prefix.length)) > DAY) await this.blobs.delete(b.key)
      }
    }
  }
}
