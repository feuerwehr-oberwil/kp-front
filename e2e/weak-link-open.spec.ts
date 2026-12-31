import { request as apiRequest, type APIRequestContext, type Page, type Route } from '@playwright/test'
import { test, expect } from './helpers'
import { buildingAlreadyRead, coverMarks, isolateFromOutside, remember, retire, seedIncident, signIn, waitForWorkspace, type Seeded } from './perf/harness'

// An Einsatz opened on a link that hangs (lib/bootCover): map tiles and the weather are asked for and
// never answered. The opening cover lifts without them once the Lage is there, and what comes
// later moves nothing the crew may be about to tap.
//
// ⚠️ OPT-IN (E2E_WORKFLOWS=1), chromium only: it writes an Einsatz of its own.

test.skip(!process.env.E2E_WORKFLOWS, 'opt-in (E2E_WORKFLOWS=1): it writes an Einsatz — run it on a private stack')

let seeded: Seeded
let station: APIRequestContext

test.beforeEach(async ({ baseURL, browserName }) => {
  test.skip(browserName !== 'chromium', 'runs on chromium only')
  station = await apiRequest.newContext({ baseURL })
  const config = await station.get('/api/config')
  test.skip(config.ok() && (await config.json()).identity?.demoMode === true, 'writes an Einsatz — never against a shared demo')
  await signIn(station)
  seeded = await seedIncident(station, `Weak link · ${Date.now().toString(36)}`)
})
test.afterEach(async () => {
  if (seeded) await retire(station, seeded.id)
  await station?.dispose()
})

/** where the bar's and the rail's buttons stand */
const places = (page: Page) => page.evaluate(() => Object.fromEntries(
  [...document.querySelectorAll('.topbar button:not(.tb-weather), nav.navrail button')].map((b, i) => {
    const r = b.getBoundingClientRect()
    return [`${i} ${b.getAttribute('aria-label') ?? b.textContent}`, [r.x, r.y, r.width].map(Math.round).join(' ')]
  })))

test('the opening cover lifts without tiles and weather, and their arrival moves no button', async ({ page, context, baseURL }) => {
  if (!baseURL) throw new Error('needs a base URL')
  await isolateFromOutside(context, baseURL, [])
  await remember(context, baseURL, seeded.id)
  await buildingAlreadyRead(context, seeded)
  await signIn(context.request)
  const held: Route[] = []
  let hung = true
  const hang = (route: Route) => { if (hung) held.push(route); else return route.fallback() }
  await context.route('**/api/weather?*', hang)
  await context.route((url) => url.origin !== new URL(baseURL).origin && /\/\d+\/\d+\/\d+/.test(url.pathname), hang)

  await page.goto('/')
  await waitForWorkspace(page)
  const marks = await coverMarks(page)
  test.info().annotations.push({ type: 'marks', description: JSON.stringify(marks) })
  expect(marks.ready_drawn_ms, 'the drawings stand').toBeGreaterThan(0)
  expect(marks.ready_cap_ms, 'not held to the cap').toBeUndefined()
  expect(marks.ready_calm_ms).toBeGreaterThan(0)
  expect(marks.ready_map_ms, 'the tiles are still on their way').toBeUndefined()

  const before = await places(page)
  hung = false
  await Promise.all(held.splice(0).map((route) => route.fallback()))
  await expect(page.locator('.tb-weather:not(.waiting)')).toBeVisible()
  await page.waitForTimeout(500) // the chip's own arrival (10-journal · tb-chip-in)
  expect(await places(page)).toEqual(before)
})
