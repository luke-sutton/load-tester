// When hosted publicly, refuse to send requests to private, loopback or cloud-metadata addresses,
// so the tool can't be used to probe the hosting provider's internal network.
import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'

const blocked = new BlockList()
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blocked.addSubnet(net, prefix, 'ipv4')
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const)
  blocked.addSubnet(net, prefix, 'ipv6')

export function isPublicAddress(ip: string): boolean {
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)
  if (mapped) return isPublicAddress(mapped[1]!)
  const family = isIP(ip)
  if (family === 4) return !blocked.check(ip, 'ipv4')
  if (family === 6) return !blocked.check(ip, 'ipv6')
  return false
}

const cache = new Map<string, { ok: boolean; at: number }>()

/** Throws if the URL's host is, or resolves to, a non-public address. Results are cached for a minute. */
export async function assertPublicUrl(url: string | URL): Promise<void> {
  const u = typeof url === 'string' ? new URL(url) : url
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  const hit = cache.get(host)
  if (hit && Date.now() - hit.at < 60_000) {
    if (!hit.ok) throw new Error(`${host} is a private or internal address, which can't be tested from a hosted copy of this tool.`)
    return
  }
  let ok: boolean
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) ok = false
  else if (isIP(host)) ok = isPublicAddress(host)
  else {
    try {
      const addrs = await lookup(host, { all: true })
      ok = addrs.length > 0 && addrs.every((a) => isPublicAddress(a.address))
    } catch {
      throw new Error(`Could not find ${host}. Check the address.`)
    }
  }
  cache.set(host, { ok, at: Date.now() })
  if (!ok) throw new Error(`${host} is a private or internal address, which can't be tested from a hosted copy of this tool.`)
}
