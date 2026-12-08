// Password login for hosted copies. Locally (127.0.0.1 only) no login is needed unless APP_PASSWORD is set.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { serverSecret } from './safety.ts'

const COOKIE = 'slt_session'
const SESSION_SEC = 7 * 24 * 3600

const sha = (s: string) => createHash('sha256').update(s).digest()

export function authRequired(hosted: boolean): boolean {
  return hosted || Boolean(process.env.APP_PASSWORD)
}

/** Why the hosted app can't run yet, if it can't. */
export function setupError(hosted: boolean): string | null {
  if (!hosted) return null
  const pw = process.env.APP_PASSWORD ?? ''
  const secret = process.env.VERIFICATION_SECRET ?? ''
  if (!pw) return 'APP_PASSWORD is not set. Add it in Netlify under Site configuration → Environment variables, then redeploy.'
  if (pw.length < 12) return 'APP_PASSWORD must be at least 12 characters.'
  if (secret.trim().length < 32) return 'VERIFICATION_SECRET must be set to at least 32 random characters, then redeploy.'
  return null
}

// Signing includes a hash of the password, so changing the password signs everyone out.
function sign(expires: number): string {
  return createHmac('sha256', serverSecret())
    .update(`session:${expires}:${sha(process.env.APP_PASSWORD ?? '').toString('hex')}`)
    .digest('hex')
}

export function checkPassword(given: string): boolean {
  const pw = process.env.APP_PASSWORD
  if (!pw) return false
  return timingSafeEqual(sha(given), sha(pw))
}

export function sessionCookie(secure: boolean): string {
  const expires = Math.floor(Date.now() / 1000) + SESSION_SEC
  return `${COOKIE}=${expires}.${sign(expires)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_SEC}${secure ? '; Secure' : ''}`
}

export function clearCookie(secure: boolean): string {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`
}

export function isAuthenticated(req: Request): boolean {
  const cookie = (req.headers.get('cookie') ?? '').split(/;\s*/).find((c) => c.startsWith(COOKIE + '='))
  if (!cookie) return false
  const [expRaw, mac] = cookie.slice(COOKIE.length + 1).split('.')
  const expires = Number(expRaw)
  if (!mac || !Number.isFinite(expires) || expires * 1000 < Date.now()) return false
  const expected = Buffer.from(sign(expires))
  const actual = Buffer.from(mac)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}
