import { reactive } from 'vue'

export const session = reactive({
  checked: false,
  hosted: false,
  authRequired: false,
  authenticated: false,
  setupError: null as string | null,
})

export async function loadSession() {
  try {
    const res = await fetch('/api/session')
    Object.assign(session, await res.json(), { checked: true })
  } catch {
    Object.assign(session, { checked: true, setupError: 'Could not reach the test server.' })
  }
}

/** fetch wrapper: sends JSON, and drops back to the login screen if the session has expired. */
export async function api(path: string, body?: unknown): Promise<Response> {
  const res = await fetch(path, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  if (res.status === 401 && session.authRequired) session.authenticated = false
  return res
}

export async function readError(res: Response): Promise<string> {
  try {
    return ((await res.json()) as { error?: string }).error ?? `Server error ${res.status}`
  } catch {
    return `Server error ${res.status}`
  }
}
