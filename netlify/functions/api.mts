// Netlify entry point: every /api/* request runs the shared API handler.
// Tests run as a series of short steps (STEP_SECONDS each, default 7), so no background
// functions are needed and it works on the free plan.
import { handleApi } from '../../server/api.ts'
import { BlobStore } from '../../server/blob-store.ts'
import { assertPublicUrl } from '../../server/guard.ts'
import { setUrlGuard } from '../../server/http.ts'
import { setHosted } from '../../server/safety.ts'

setHosted(true)
setUrlGuard(assertPublicUrl)
const store = new BlobStore()
const stepBudgetMs = Math.min(20, Math.max(4, Number(process.env.STEP_SECONDS ?? 7))) * 1000

export default (req: Request) => handleApi(req, { store, hosted: true, stepBudgetMs })

export const config = { path: '/api/*' }
