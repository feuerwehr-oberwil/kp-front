// The proxy's session rules against a station that answers late or out of order.
// Usage: swift build, then `node session.mjs <path of the ProxyCheck binary>`
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = 8961, STATION = 8962, OTHER = 8963
const app = `http://127.0.0.1:${PORT}`
/** the session the next invitation brings */
let invite = 'm1'
/** what the station got, and the answers a test holds back */
const got = [], held = new Map(), asleep = new Set()
const hold = (path) => { let go; const until = new Promise((r) => { go = r }); held.set(path, until); return () => { held.delete(path); go() } }
const user = (id, role = 'editor') => JSON.stringify({ id, role })
const station = (name) => createServer(async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  got.push(`${req.method} ${req.url} ${req.headers.cookie ?? '-'}`)
  const who = body ? JSON.parse(body).user_id : /access_token=(\w+)/.exec(req.headers.cookie ?? '')?.[1]
  const path = decodeURIComponent(req.url.split('?')[0]), until = held.get(path)
  if (until) await until
  if (req.url === '/api/config' && asleep.has(name)) { res.statusCode = 500; return res.end('{}') }
  if (req.url === '/api/config') return res.end(JSON.stringify({ identity: { appName: name } }))
  if (path === '/api/auth/logout') { res.setHeader('Set-Cookie', ['access_token=""; Path=/; Max-Age=0']); return res.end('{}') }
  if (path === '/api/auth/login') { res.setHeader('Set-Cookie', [`access_token=${who}; Path=/; HttpOnly`]); return res.end(user(who)) }
  // a member of the crew: a session of their own, renewed by «me»
  if (path.startsWith('/api/crew/')) {
    const cookie = req.headers.cookie ?? ''
    if (req.method === 'POST' && path === '/api/crew/session') res.setHeader('Set-Cookie', [`crew_session=${invite}; Path=/; HttpOnly`, 'access_token=stray; Path=/'])
    else if (path === '/api/crew/proxy') { res.statusCode = 401; res.setHeader('Set-Cookie', ['crew_session=""; Path=/; Max-Age=0']) }
    else if (!/crew_session=m\d/.test(cookie)) res.statusCode = 401
    else if (path === '/api/crew/me') res.setHeader('Set-Cookie', [`${/crew_session=m\d/.exec(cookie)[0]}; Path=/; Max-Age=1000`])
    return res.end('{}')
  }
  if (path === '/api/auth/roster' || path.startsWith('/api/branding/file/')) return res.end('[]')
  if (!who) { res.statusCode = 401; return res.end('{}') }
  if (path === '/api/auth/refresh') { res.setHeader('Set-Cookie', [`access_token=${who}2; Path=/; HttpOnly`]); return res.end(user(who)) }
  if (path === '/api/other') res.setHeader('Set-Cookie', ['access_token=stray; Path=/', 'crew_session=stray; Path=/'])
  if (path === '/api/auth/me') return res.end(user(who.replace(/2$/, '')))
  res.end('{}')
})
const ask = (path, body, init) => fetch(app + path, { method: body === undefined ? 'GET' : 'POST', body: body && JSON.stringify(body), ...init })
const status = (answer) => answer.then((r) => r.status, () => 'none')
const pause = (ms = 150) => new Promise((r) => setTimeout(r, ms))
const cookieNow = async () => { await ask('/api/incidents'); return got.at(-1).split(' ')[2] }
const login = (id) => status(ask('/api/auth/login', { user_id: id }))

const servers = [station('Wehr').listen(STATION), station('Andere').listen(OTHER)]
const kept = mkdtempSync(join(tmpdir(), 'kp-'))
const proxy = spawn(process.argv[2], [String(PORT), tmpdir(), kept], { stdio: 'inherit' })
try {
  for (let i = 0; i < 50 && await status(ask('/__kp/station')) !== 200; i++) await pause(100)

  // two confirmations at once: one station
  let go = hold('/api/config')
  const first = ask('/__kp/station', { url: `http://127.0.0.1:${STATION}`, take: true }).then((r) => r.json(), () => null)
  const second = ask('/__kp/station', { url: `http://127.0.0.1:${OTHER}`, take: true }).then((r) => r.json(), () => null)
  await pause(); go()
  const taken = [await first, await second].filter((a) => a?.ok)
  assert.equal(taken.length, 1, 'only one station is taken')
  assert.equal((await (await ask('/__kp/station')).json()).url, taken[0].url)
  if (taken[0].url.endsWith(String(OTHER))) { await fetch(`${app}/__kp/station`, { method: 'DELETE' }); await ask('/__kp/station', { url: `http://127.0.0.1:${STATION}`, take: true }) }

  // beside a station the page cannot have another server asked
  const asked = got.length
  assert.equal(await status(ask('/__kp/station', { url: `http://127.0.0.1:${OTHER}`, take: false })), 400)
  assert.equal(got.length, asked, 'the other server heard nothing')

  // two sign-ins at once: one after the other, and the cookie is the last one's
  go = hold('/api/auth/login')
  const a = login('a'); await pause(50)
  const b = login('b'); await pause()
  assert.equal(got.filter((l) => l.includes('/login')).length, 1, 'the second waits')
  go()
  assert.deepEqual([await a, await b], [200, 200])
  assert.equal(await cookieNow(), 'access_token=b')

  // «who am I» asked by b, answered after b signed out: the page gets nothing, the session stays closed
  go = hold('/api/auth/me')
  const late = status(ask('/api/auth/me')); await pause()
  assert.equal(await status(ask('/api/auth/logout', {})), 200)
  assert.match(got.at(-1), /logout access_token=b/, 'the sign-out still has the cookies')
  go()
  assert.equal(await late, 'none')
  assert.equal(await cookieNow(), '-')

  // the sign-out counts at once, also while the station does not answer it
  assert.equal(await login('a'), 200)
  go = hold('/api/auth/logout')
  const out = status(ask('/api/auth/logout', {})); await pause()
  assert.equal(await cookieNow(), '-')
  const next = login('b'); await pause()
  assert.ok(!got.at(-1).includes('/login'), 'the next sign-in waits for it')
  go()
  assert.deepEqual([await out, await next], [200, 200])
  assert.equal(await cookieNow(), 'access_token=b')

  // a renewal keeps the session; a refused one says so
  assert.equal(await status(ask('/api/auth/refresh', {}, { body: undefined })), 200)
  assert.equal(await cookieNow(), 'access_token=b2')
  assert.equal(await status(ask('/api/auth/me')), 200)

  // a sign-out that waits for a renewal: over at once, and the station hears of it with the renewed
  // session, also when the page has given up on both
  go = hold('/api/auth/refresh')
  const renewed = status(ask('/api/auth/refresh', {}, { body: undefined })); await pause()
  assert.equal(await status(ask('/api/auth/logout', {}, { signal: AbortSignal.timeout(100) })), 'none')
  assert.equal(await cookieNow(), '-')
  go()
  assert.equal(await renewed, 'none'); await pause()
  assert.match(got.at(-1), /logout access_token=b22/, 'the sign-out ends the renewed session')
  assert.equal(await cookieNow(), '-')

  // a sign-in that still waits when a sign-out comes is from before it
  assert.equal(await login('a'), 200)
  go = hold('/api/auth/refresh')
  void status(ask('/api/auth/refresh', {}, { body: undefined })); await pause(50)
  const before = login('b'); await pause(50)
  const after = status(ask('/api/auth/logout', {})); await pause(50)
  go()
  assert.deepEqual([await before, await after], ['none', 200])
  assert.equal(await cookieNow(), '-')

  // a sign-in is one however its address is written, and an Einsatz link beside it changes nothing
  assert.equal(await status(ask('/api/auth/%6Cogin?x=1', { user_id: 'a' }, { headers: { 'X-Incident-Link': 'use' } })), 200)
  assert.equal(await cookieNow(), 'access_token=a')
  // …and no other answer brings a session
  assert.equal(await status(ask('/api/other')), 200)
  assert.equal(await cookieNow(), 'access_token=a')

  // an answer for a, still on its way when a signs out: the page never gets it
  go = hold('/api/media/1')
  const picture = status(ask('/api/media/1')); await pause()
  await status(ask('/api/auth/logout', {}))
  go()
  assert.equal(await picture, 'none')

  // the login screen asks for the names and the logo before the page's own word of the sign-out is here:
  // it gets them
  for (const open of ['/api/auth/roster', '/api/branding/file/branding/logo.png']) {
    assert.equal(await login('a'), 200)
    await status(ask('/api/auth/logout', {}))
    go = hold(open)
    const asked = status(ask(open)); await pause()
    assert.equal(await status(ask('/__kp/session', { kind: 'logged-out' })), 200)
    go()
    assert.equal(await asked, 200, open)
  }

  // the page gives up on a sign-in: nobody is signed in behind it
  go = hold('/api/auth/login')
  assert.equal(await status(ask('/api/auth/login', { user_id: 'a' }, { signal: AbortSignal.timeout(100) })), 'none')
  await pause(); go(); await pause()
  assert.equal(await cookieNow(), '-')

  // the member's session stands beside the account's and neither ends the other; it goes to the crew's part only
  assert.equal(await login('a'), 200)
  assert.equal(await status(ask('/api/crew/session', { invite: 'x' })), 200)
  const both = async () => { await ask('/api/crew/alarms'); return got.at(-1).split(' ').slice(2).join(' ') }
  assert.equal(await both(), 'access_token=a; crew_session=m1')
  for (const path of ['/api/incidents', '/api/crewmen', '/api/auth/me']) {
    await ask(path)
    assert.match(got.at(-1), / access_token=a$/, `${path} never sees it`)
  }
  assert.ok(!readdirSync(kept).some((file) => readFileSync(join(kept, file)).includes('crew_session')), 'and it is in no file')
  assert.equal(await status(ask('/api/other')), 200)
  assert.equal(await both(), 'access_token=a; crew_session=m1', 'only the crew’s own answers bring its session')
  assert.equal(await status(ask('/api/auth/logout', {})), 200)
  assert.equal(await status(ask('/__kp/session', { kind: 'logged-out' })), 200)
  assert.equal(await both(), 'crew_session=m1')

  // the account signs out while the member's page loads: the member gets the answer
  go = hold('/api/crew/me')
  const mine = status(ask('/api/crew/me')); await pause()
  await status(ask('/api/auth/logout', {}))
  go()
  assert.equal(await mine, 200)

  // a new sign-in while «me» of the one before still runs: the late answer brings the old session back to nobody
  go = hold('/api/crew/me')
  const overtaken = status(ask('/api/crew/me')); await pause()
  invite = 'm2'
  assert.equal(await status(ask('/api/crew/session', { invite: 'y' })), 200)
  assert.equal(await both(), 'crew_session=m2')
  go()
  assert.equal(await overtaken, 'none'); await pause()
  assert.equal(await both(), 'crew_session=m2')
  // …and no answer ends a session, whoever on the way made it
  assert.equal(await status(ask('/api/crew/proxy')), 401)
  assert.equal(await both(), 'crew_session=m2')

  // the member's sign-out counts at once, also when the page gives up, and a late renewal brings nothing back
  assert.equal(await login('a'), 200)
  go = hold('/api/crew/me')
  const old = status(ask('/api/crew/me')); await pause()
  const end = hold('/api/crew/session')
  assert.equal(await status(ask('/api/crew/session', undefined, { method: 'DELETE', signal: AbortSignal.timeout(100) })), 'none')
  assert.match(got.at(-1), /^DELETE .*crew_session=m2/, 'the station hears which session ends')
  assert.equal(await both(), 'access_token=a')
  go(); end()
  assert.equal(await old, 'none'); await pause()
  assert.equal(await both(), 'access_token=a')

  // a server that sleeps is asked again after 3 s, but not once a station is taken
  await fetch(`${app}/__kp/station`, { method: 'DELETE' })
  asleep.add('Andere')
  const configs = () => got.filter((l) => l.includes('/api/config')).length, sofar = configs()
  const waits = status(ask('/__kp/station', { url: `http://127.0.0.1:${OTHER}`, take: false })); await pause()
  assert.equal(await status(ask('/__kp/station', { url: `http://127.0.0.1:${STATION}`, take: true })), 200)
  assert.equal(await waits, 'none')
  assert.equal(configs(), sofar + 2, 'the sleeping server is left alone')

  console.log('ok')
} finally {
  proxy.kill()
  servers.forEach((s) => s.close())
}
