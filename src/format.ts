export function ms(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '–'
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 1 : 2)} s` : `${Math.round(n)} ms`
}

export function bytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '–'
  if (n < 1024) return `${n} B`
  if (n < 1_048_576) return `${Math.round(n / 1024)} KB`
  return `${(n / 1_048_576).toFixed(1)} MB`
}

export function pct(n: number | null | undefined, digits = 1): string {
  if (n == null || !Number.isFinite(n)) return '–'
  return `${(n * 100).toFixed(digits)}%`
}

export function path(u: string): string {
  try {
    const x = new URL(u)
    return (x.pathname + x.search) || '/'
  } catch {
    return u
  }
}

export function duration(sec: number): string {
  if (sec < 60) return `${sec}s`
  return `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, '0')}s`
}
