// By-hand WebKit check (owner, 24.12.2026, his iPhone): a plan opens whole and centred in the FREE
// area – under the top bar and the message strip, above the chip row – and stands still under a hand
// when a message comes or goes.
//
//   node e2e/plan-free-area.mjs <base url> [out dir for the shots]
//
// Needs a throwaway stack with the demo data (it writes the Trupps of the first Einsatz: with and
// without a ready Sicherungstrupp). Four devices look at that Einsatz at once. The iPhone and iPad app's
// safe area is written into the CSS (ios-standalone.mjs): WebKit on Linux reads `env()` as 0.
import { createRequire } from 'node:module'
import path from 'node:path'
import { phoneContext } from './ios-standalone.mjs'

const { webkit } = createRequire(path.join(process.cwd(), 'package.json'))('@playwright/test')
const [, , BASE, OUT] = process.argv
const DEVICES = {
  // the Capacitor app: the web view runs up behind the status bar and the Dynamic Island
  'iphone-app': { viewport: { width: 402, height: 874 }, standalone: true, safe: { top: 59, bottom: 34 } },
  'iphone-web': { viewport: { width: 390, height: 844 }, standalone: false },
  'iphone-turned': { viewport: { width: 844, height: 390 }, standalone: false },
  'ipad-app': { viewport: { width: 1180, height: 820 }, standalone: true, safe: { top: 24, bottom: 20 } },
}
const H = { 'X-Incident-Link': 'off' }
let red = 0
const say = (ok, line) => { if (!ok) red += 1; console.log(ok ? 'ok ' : 'RED', line) }

const login = async (request) => {
  const roster = await (await request.get('/api/auth/roster', { headers: H })).json()
  await request.post('/api/auth/login', { headers: H, data: { user_id: roster.find((u) => u.role === 'editor').id, pin: '000000' } })
}

/** what stands on the glass: the sheet, and the free area between the lowest thing above it and the
 *  highest thing below it */
const look = (page) => page.evaluate(() => {
  const r = (q) => { const b = document.querySelector(q)?.getBoundingClientRect(); return b?.height ? b : null }
  const canvas = r('.wb-canvas'), sheet = r('.wb-board'), bar = r('.topbar'), strip = r('.ml')
  const row = document.querySelector('.wb-botleft.wb-beside') ? null : r('.wb-botleft')
  return {
    sheet: [sheet.left, sheet.top, sheet.right, sheet.bottom].map(Math.round), strip: strip && Math.round(strip.bottom),
    top: Math.round(Math.max(bar.bottom, strip?.bottom ?? 0)), foot: Math.round(row?.top ?? canvas.bottom),
  }
})
const quiet = {} // each device's sheet width with no message
const inFreeArea = (name, what, v) => {
  const over = v.sheet[1] - v.top, under = v.foot - v.sheet[3], width = v.sheet[2] - v.sheet[0]
  if (!v.strip) quiet[name] = width
  // two messages on a phone: the sheet does not get smaller than whiteboard · MIN_REST, its foot stays free
  const share = width / (quiet[name] ?? width), smallest = Math.abs(share - 0.6) < 0.01
  say(under >= 0 && share > 0.59 && (smallest || (over >= 0 && Math.abs(over - under) <= 16)), `${name} · ${what}${smallest ? ' (smallest)' : ''}: ${over}px over the sheet, ${under}px under it ${JSON.stringify(v)}`)
}

const browser = await webkit.launch()
const station = await browser.newContext({ baseURL: BASE })
await login(station.request)
const id = process.env.INCIDENT ?? (await (await station.request.get('/api/incidents', { headers: H })).json())[0].id
/** «Kein Sicherungstrupp bereit» comes (another device's save) or goes */
const message = async (on) => {
  const url = `/api/incidents/${id}/workspace`
  const { workspace, workspace_rev: base_rev } = await (await station.request.get(url, { headers: H })).json()
  const now = new Date().toISOString()
  const inside = workspace.trupps.filter((t) => t.status === 'aktiv').map((t) => ({ ...t, lastContactTime: now }))
  const { entryTime: _e, lastContactTime: _c, ...idle } = inside[0]
  const safety = { ...idle, id: 'plan-free-area-safety', name: 'Weber Marco', auftrag: 'sichern', status: 'angemeldet', ...(on ? { removedAt: now } : {}) }
  const res = await station.request.put(url, { headers: H, data: { workspace: { ...workspace, trupps: [...inside, safety] }, base_rev } })
  if (!res.ok()) throw new Error(`workspace ${res.status()} ${(await res.text()).slice(0, 200)}`)
}

await message(true)
const pages = await Promise.all(Object.entries(DEVICES).map(async ([name, frame]) => {
  const ctx = await phoneContext(browser, { kb: 0, screen: frame.viewport, ...frame }, BASE)
  // the API past the safe-area rewrite, and a station instead of the demo (no welcome card, no ribbon)
  await ctx.route('**/api/**', (r) => r.continue())
  await ctx.route('**/api/config', async (r) => {
    const res = await r.fetch(); const json = await res.json()
    if (json.identity) { json.identity.demoMode = false; json.identity.demoNote = null }
    await r.fulfill({ response: res, json })
  })
  await login(ctx.request)
  await ctx.addCookies([{ name: 'kp-front-prefs', url: BASE, value: encodeURIComponent(JSON.stringify({ incidentId: id, incidentChosenAt: Date.now(), mode: 'plans', modeIncidentId: id, theme: 'day', deviceNameAsked: true })) }])
  await ctx.addInitScript(() => { navigator.sendBeacon = () => true })
  const page = await ctx.newPage(); page.setDefaultTimeout(60_000)
  await page.goto('/')
  try { await page.locator('.wb-board').waitFor(); await page.locator('.ml').waitFor() } catch (e) {
    await page.screenshot({ path: `${OUT ?? '.'}/${name}-stuck.png` }); throw new Error(`${name}: ${e.message.split('\n')[0]}`)
  }
  return [name, page]
}))
const settle = () => new Promise((r) => setTimeout(r, 1500))
const all = (fn) => Promise.all(pages.map(([name, page]) => fn(name, page)))
const shoot = (what) => all((name, page) => OUT && page.screenshot({ path: `${OUT}/${name}-${what}.png` }))
const comes = () => all((_n, page) => page.locator('.ml').waitFor()), goes = () => all((_n, page) => page.locator('.ml').waitFor({ state: 'detached' }))
const still = (before) => all(async (name, page) => {
  const now = await look(page), was = before[name]
  say(now.sheet.join() === was.sheet.join() && now.strip !== was.strip, `${name} · ${was.what}: ${was.sheet.join()} → ${now.sheet.join()}`)
})
const seen = async (what) => Object.fromEntries(await all(async (name, page) => [name, { ...(await look(page)), what }]))

await settle()
await all(async (name, page) => inFreeArea(name, 'opens under a message', await look(page))); await shoot('message')
await message(false); await goes(); await settle()
await all(async (name, page) => inFreeArea(name, 'the message went', await look(page))); await shoot('quiet')

// a tool in the hand: the message lies over the sheet, which stands still
await all((_n, page) => page.getByRole('button', { name: 'Messen' }).first().click()); await settle()
const armed = await seen('a message comes while Messen is on')
await message(true); await comes(); await settle(); await still(armed)
await all((_n, page) => page.keyboard.press('Escape')); await settle()

// zoomed by hand
await all((_n, page) => page.locator('.wb-canvas').evaluate((el) => {
  const b = el.getBoundingClientRect()
  for (let i = 0; i < 4; i++) el.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2, bubbles: true, cancelable: true }))
})); await settle()
const zoomed = await seen('a message goes while the sheet is zoomed')
await message(false); await goes(); await settle(); await still(zoomed)
await message(true); await comes()
await all((_n, page) => page.getByRole('button', { name: 'Einpassen' }).first().click()); await settle()
await all(async (name, page) => inFreeArea(name, '«Einpassen» under a message', await look(page)))

await all((_n, page) => page.context().setOffline(true)); await settle()
await all(async (name, page) => inFreeArea(name, 'offline', await look(page))); await shoot('offline')
await browser.close()
console.log(red ? `${red} red` : 'all ok')
process.exit(red ? 1 : 0)
