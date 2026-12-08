// Local server: runs the same API as the Netlify function, plus serves the built dashboard.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { handleApi } from './api.ts'
import { setHosted } from './safety.ts'
import { MemoryStore } from './store.ts'

const PORT = Number(process.env.PORT ?? 3001)
// Only listen on this machine: a load generator should not be reachable from the network.
const HOST = '127.0.0.1'
const DIST = join(import.meta.dirname, '..', 'dist')

setHosted(false)
const store = new MemoryStore()
const stepBudgetMs = Number(process.env.STEP_SECONDS ?? 7) * 1000

async function toRequest(req: IncomingMessage): Promise<Request> {
  const headers = new Headers()
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) v.forEach((x) => headers.append(k, x))
    else if (v !== undefined) headers.set(k, v)
  }
  let body: Buffer | undefined
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    body = Buffer.concat(chunks)
  }
  return new Request(`http://${req.headers.host ?? 'localhost'}${req.url ?? '/'}`, { method: req.method, headers, body })
}

async function sendResponse(res: ServerResponse, response: Response) {
  const headers: Record<string, string | string[]> = {}
  response.headers.forEach((v, k) => {
    if (k !== 'set-cookie') headers[k] = v
  })
  const cookies = response.headers.getSetCookie()
  if (cookies.length) headers['set-cookie'] = cookies
  res.writeHead(response.status, headers)
  res.end(Buffer.from(await response.arrayBuffer()))
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.json': 'application/json',
}

function serveStatic(req: IncomingMessage, res: ServerResponse) {
  if (!existsSync(DIST)) {
    res.writeHead(404, { 'content-type': 'text/plain' })
    return res.end('Dashboard not built. Run "npm run build", or use "npm run dev" during development.')
  }
  const path = normalize(decodeURIComponent((req.url ?? '/').split('?')[0]!)).replace(/^(\.\.[/\\])+/, '')
  let file = join(DIST, path)
  if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html')
  res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' })
  createReadStream(file).pipe(res)
}

const server = createServer(async (req, res) => {
  try {
    if ((req.url ?? '').startsWith('/api/')) return await sendResponse(res, await handleApi(await toRequest(req), { store, hosted: false, stepBudgetMs }))
    serveStatic(req, res)
  } catch (err) {
    res.writeHead(500, { 'content-type': 'text/plain' })
    res.end(String(err))
  }
})

server.listen(PORT, HOST, () => {
  console.log(`Load tester API listening on http://${HOST}:${PORT}`)
  if (existsSync(DIST)) console.log(`Dashboard: http://localhost:${PORT}`)
})
