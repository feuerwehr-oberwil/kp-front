// The proxy's session rules against a station that answers late or out of order.
// Usage: swift build, then `node session.mjs <path of the ProxyCheck binary>`
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const PORT = 8961, STATION = 8962, OTHER = 8963
const app = `http://127.0.0.1:${PORT}`
/** what the station got, and the answers a test holds back */
const got = [], held = new Map(), asleep = new Set(), refused = new Set()
const hold = (path) => { let go; const until = new Promise((r) => { go = r }); held.set(path, until); return () => { held.delete(path); go() } }
/** the session has always run out: the copies stay readable until the station refuses it */
const user = (id, role = 'editor') => JSON.stringify({ id, role, session_until: '2020-01-01T00:00:00.123456+00:00' })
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
  if (path === '/api/auth/roster' || path.startsWith('/api/branding/file/')) return res.end('[]')
  if (!who || refused.has(path)) { res.statusCode = 401; return res.end('{}') }
  if (path === '/api/auth/refresh') { res.setHeader('Set-Cookie', [`access_token=${who}2; Path=/; HttpOnly`]); return res.end(user(who)) }
  if (path === '/api/other') res.setHeader('Set-Cookie', ['access_token=stray; Path=/'])
  if (path === '/api/auth/me') return res.end(user(who.replace(/2$/, '')))
  res.end('{}')
})
const ask = (path, body, init) => fetch(app + path, { method: body === undefined ? 'GET' : 'POST', body: body && JSON.stringify(body), ...init })
const status = (answer) => answer.then((r) => r.status, () => 'none')
const pause = (ms = 150) => new Promise((r) => setTimeout(r, ms))
const cookieNow = async () => { await ask('/api/incidents'); return got.at(-1).split(' ')[2] }
const login = (id) => status(ask('/api/auth/login', { user_id: id }))

const servers = [station('Wehr').listen(STATION), station('Andere').listen(OTHER)]
const data = mkdtempSync(join(tmpdir(), 'kp-'))
const proxy = spawn(process.argv[2], [String(PORT), tmpdir(), data], { stdio: 'inherit' })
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
  // copies past their age, and a station that does not answer: a picture shows at once, reference data
  // after 3 s. The late answer renews both, and each is asked for once
  assert.equal(await login('a'), 200)
  const photo = '/api/reference/checklists:brand:p1?v=1', layer = '/api/reference/geo:wasser'
  const took = async (path) => { const from = Date.now(); assert.equal(await status(ask(path)), 200, path); return Date.now() - from }
  const asks = (path) => got.filter((l) => l.startsWith(`GET ${path} `)).length
  await took(photo); await took(layer); await pause()
  const age = new DatabaseSync(join(data, 'station.sqlite'))
  age.exec("UPDATE entries SET at = at - 200 * 86400 WHERE cache IN ('checklist-assets', 'station-geodata')")
  age.close()
  const goes = [hold(photo.split('?')[0]), hold(layer)]
  assert.ok(await took(photo) < 1000, 'the old picture at once')
  assert.ok(await took(photo) < 1000)
  const waited = await took(layer)
  assert.ok(waited > 2500 && waited < 5000, `the old layer after 3 s (${waited} ms)`)
  assert.equal(asks(photo), 2, 'renewed by one request')
  for (const g of goes) g()
  await pause()
  assert.ok(await took(photo) < 1000)
  assert.equal(asks(photo), 2, 'fresh again')

  // …and a map tile, whatever its map server does
  const tile = 'a.basemaps.cartocdn.com/rastertiles/voyager/17/1/1.png', old = Date.now() - 40 * 86_400_000
  const put = await fetch(`${app}/__kp/entry?cache=tile%3Astation&at=${old}&url=${encodeURIComponent(`https://${tile}`)}`, { method: 'PUT', body: 'old tile' })
  assert.equal(put.status, 200)
  assert.ok(await took(`/__kp/t/${tile}`) < 1000, 'the old tile at once')

  // the station refuses to renew the session and is not reached again: the copies went with the refusal
  refused.add('/api/auth/refresh')
  assert.equal(await status(ask('/api/auth/refresh', {}, { body: undefined })), 401)
  refused.clear()
  const gone = hold(photo.split('?')[0])
  const copy = status(ask(photo, undefined, { signal: AbortSignal.timeout(1000) }))
  assert.equal(await copy, 'none', 'no copy after a refused renewal')
  gone()
  assert.equal(await cookieNow(), '-')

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
