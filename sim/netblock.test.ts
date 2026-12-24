// Proof that the sim test process has no outbound network (sim/netblock.ts).
// 192.0.2.1 is TEST-NET-1 (RFC 5737): no host has this address, so even a broken block
// sends nothing to a live system.
import net from 'node:net'
import { describe, expect, it } from 'vitest'

describe('the sim test process has no outbound network', () => {
  it('a socket to a non-loopback address throws before it connects', () => {
    expect(() => net.connect({ host: '192.0.2.1', port: 80 })).toThrow(/sim\/netblock/)
    expect(() => net.connect(80, 'example.invalid')).toThrow(/sim\/netblock/)
  })

  it('fetch to a non-loopback address fails with the block as its cause', async () => {
    const error = await fetch('http://192.0.2.1/').then(() => null, (e: unknown) => e)
    expect(error).toBeInstanceOf(Error)
    expect(String((error as Error & { cause?: unknown }).cause)).toMatch(/sim\/netblock/)
  })

  it('a loopback connection is still allowed (it fails only because nothing listens)', async () => {
    const outcome = await new Promise<string>((resolve) => {
      const socket = net.connect({ host: '127.0.0.1', port: 9 })
      socket.on('connect', () => { socket.destroy(); resolve('connected') })
      socket.on('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? 'error'))
    })
    expect(outcome).toMatch(/connected|ECONNREFUSED|ENETUNREACH|EADDRNOTAVAIL/)
  })
})
