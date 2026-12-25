import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, expect } from './helpers'

// An update arrives as a patch (public/sw-app-patch.js, backend/app/app_patches.py), with the built
// app and the real Workbox. The script leans on Workbox: that it asks the global `fetch` for each
// file it lacks, how it names its cache, how it writes index.html's revision into the key. If an
// upgrade changes one of these, every update silently costs whole files again – this test turns red.
//
// The stack serves one build only, so a proxy makes the older one: one chunk has another name and
// other bytes there. The proxy also answers for the patch, made by hand; the server's own is in
// backend/tests/test_app_patches.py and read by src/lib/swAppPatch.test.ts.
test('an update rebuilds a changed chunk from the installed one', async ({ page, baseURL, browserName }) => {
  test.skip(browserName !== 'chromium', 'Offline service-worker automation requires Chromium')
  if (!baseURL) throw new Error('A production stack is required for the update')
  const upstream = new URL(baseURL).origin
  const sw = await (await page.request.get('/sw.js')).text()
  const inWorker = (pattern: RegExp) => { const found = pattern.exec(sw)?.[1]; if (!found) throw new Error(`sw.js has no ${pattern}`); return found }
  const revision = inWorker(/url:"index\.html",revision:"(\w+)"/)
  // a chunk the sign-in screen never loads, so only the worker asks for it
  const chunk = inWorker(/assets\/(HelpOverlay-[\w-]{8}\.js)/)
  const body = await (await page.request.get(`/assets/${chunk}`)).body()
  const oldRevision = '0'.repeat(32), oldChunk = 'HelpOverlay-00000000.js', oldBody = Buffer.from(body)
  oldBody.writeUInt8(body.readUInt8(10) ^ 1, 10) // one byte differs between the builds

  const varint = (n: number) => { const out: number[] = []; do { out.push(n % 128 + (n >= 128 ? 128 : 0)); n = Math.floor(n / 128) } while (n) ; return out }
  const parts = [[...varint(body.length), 0, 0], [10], [body.readUInt8(10)], []]
  const file = { name: chunk, from: oldChunk, size: body.length, sha256: createHash('sha256').update(body).digest('hex'), parts: parts.map((p) => p.length) }
  const patch = Buffer.concat([Buffer.from(JSON.stringify({ files: [file] }) + '\n'), Buffer.from(parts.flat())])

  let updated = false
  let indexBuild = revision // the build the server names on index.html
  const asked: string[] = []
  const server = createServer(async (request, response) => {
    const path = new URL(request.url || '/', upstream).pathname
    const send = (status: number, type: string, data: Buffer | string) => { response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' }); response.end(data) }
    try {
      if (path.startsWith('/api/')) return send(path.startsWith('/api/auth/') && path !== '/api/auth/roster' ? 401 : 200, 'application/json', path === '/api/auth/roster' ? '[]' : '{}')
      if (updated) asked.push(path)
      if (path === `/app-patch/${oldRevision}`) return send(200, 'application/vnd.kp-front.app-patch', patch)
      if (path === `/assets/${oldChunk}`) return send(200, 'text/javascript', oldBody)
      if (path === '/sw.js') return send(200, 'text/javascript', updated ? sw : sw.replaceAll(revision, oldRevision).replaceAll(chunk, oldChunk))
      if (path === '/index.html' && updated) response.setHeader('X-App-Build', indexBuild)
      const answer = await fetch(upstream + path, { redirect: 'error' })
      return send(answer.status, answer.headers.get('Content-Type') || 'application/octet-stream', Buffer.from(await answer.arrayBuffer()))
    } catch {
      return send(502, 'text/plain', '')
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
    await expect(page.locator('.login-state')).toBeVisible()
    await page.evaluate(async () => { await navigator.serviceWorker.ready })
    const inPrecache = (name: string) => page.evaluate(async (url) => (await caches.match(url))?.text() ?? null, `/assets/${name}`)
    expect(await inPrecache(oldChunk)).toBe(oldBody.toString())

    await page.locator('body').click({ position: { x: 1, y: 1 } }) // touched: the update waits, no reload
    updated = true
    // the server changes its build between sw.js and index.html: nothing of this install may stay
    indexBuild = 'f'.repeat(32)
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready
      await registration.update()
      const worker = registration.installing
      if (worker) await new Promise<void>((resolve) => worker.addEventListener('statechange', () => { if (worker.state === 'redundant' || worker.state === 'installed') resolve() }))
    })
    expect(asked).toContain('/index.html')
    expect(await page.evaluate(async () => !!(await navigator.serviceWorker.ready).waiting)).toBe(false)
    expect(await page.evaluate(async (url) => !!(await caches.match(url)), `/index.html?__WB_REVISION__=${revision}`)).toBe(false)

    indexBuild = revision
    asked.length = 0
    await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update() })
    await expect.poll(() => page.evaluate(async () => !!(await navigator.serviceWorker.ready).waiting)).toBe(true)
    expect(await inPrecache(chunk)).toBe(body.toString())
    expect(asked.filter((path) => path.startsWith('/assets/') || path.startsWith('/app-patch/'))).toEqual([`/app-patch/${oldRevision}`])
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
