// Vitest setup file of the sim harness: the test process may talk to loopback only.
// Every other connection throws, so a test that reaches for a live host fails instead of
// sending a request. `sim/netblock.test.ts` proves the block. The campaign also runs inside a
// network namespace without a route (`unshare -rn`, see sim/README.md): two independent locks.
import net from 'node:net'

const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|::1|\[::1\])$/

type ConnectOptions = { host?: string; path?: string }

/** The host a `Socket.connect` call names. Node passes raw arguments or one normalised array. */
function hostOf(args: unknown[]): string {
  const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0]
  if (typeof first === 'object' && first !== null) {
    const o = first as ConnectOptions
    return o.path ? 'localhost' : (o.host ?? 'localhost') // a path is a local pipe
  }
  return typeof args[1] === 'string' ? args[1] : 'localhost'
}

const connect = net.Socket.prototype.connect as (this: net.Socket, ...args: unknown[]) => net.Socket
net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
  const host = hostOf(args)
  if (!LOOPBACK.test(host)) throw new Error(`sim/netblock: outbound connection to "${host}" refused`)
  return connect.apply(this, args)
} as typeof net.Socket.prototype.connect
