// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { appConfig } from '../../config/appConfig'
import { openOfflineScreen, setupShownKey } from '../../lib/openOfflineScreen'
import { AppMenuRows } from '../panels/AppMenuRows'
import { OfflineHost } from './OfflineHost'
import OfflineScreen from './OfflineScreen'
import { refreshDevice } from '../../lib/native/offlineReadiness'
import { publishArea } from '../../lib/stationRasterStatus'

const data = vi.hoisted(() => ({ channelOff: false, catalogueSource: 'network', catalogueError: undefined as unknown, catalogueDate: '2026-12-04', nextDate: '2026-12-04', objects: [] as string[], nextObjects: [] as string[], phase: 'running', reason: 'file', count: 2, held: 2, addressDate: '2026-12-06', work: { items: 2, total: 100, done: 40 } as { items: number; total: number; done: number } | undefined, allRegisters: false, pause: vi.fn(), sync: vi.fn().mockResolvedValue(undefined), pick: vi.fn(), show: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../../lib/native/planSync', async original => {
  const { plansUsable } = await original<typeof import('../../lib/native/planSync')>()
  const state = { get phase() { return data.phase }, get reason() { return data.reason }, get count() { return data.count }, get held() { return data.phase === 'complete' ? 5 : data.held }, get work() { return data.work }, checked: 1234567, changed: 2, loadedBytes: 1024, folderName: 'Plans', total: 5, bytes: 2048, last: 3600000 }
  return { subscribe: () => () => {}, snapshot: () => state, pausePlans: data.pause, sync: data.sync, choosePlanFolder: data.pick, plansUsable }
})
vi.mock('../../lib/native/planSync/files', () => ({ folder: { pick: data.pick, show: data.show } }))
vi.mock('../../lib/api/stationReference', async original => ({
  ...await original<typeof import('../../lib/api/stationReference')>(),
  loadStationObjects: async () => {
    data.catalogueDate = data.nextDate
    data.objects = data.nextObjects
    return { value: { generatedAt: data.catalogueDate, objects: data.objects }, source: data.catalogueSource, error: data.catalogueError }
  }, storedStationObjects: async () => ({ objects: data.objects, generatedAt: data.catalogueDate }), storedBuildingCount: async () => 0,
}))
vi.mock('../../lib/karte/stationAddresses', async original => ({
  ...await original<typeof import('../../lib/karte/stationAddresses')>(), loadAddressRegister: async () => { data.addressDate = '2026-12-07'; return { value: { generatedAt: data.addressDate }, source: 'network' } }, storedAddresses: async () => data.allRegisters ? { rows: [1], generatedAt: data.addressDate } : null,
}))
vi.mock('../../lib/karte/stationBuildings', async original => ({
  ...await original<typeof import('../../lib/karte/stationBuildings')>(), loadBuildings: async () => {}, storedBuildings: async () => data.allRegisters ? { rows: { one: {} }, generatedAt: '2026-12-06' } : null,
}))
vi.mock('../../lib/alarmPollHealth', async original => ({
  ...await original<typeof import('../../lib/alarmPollHealth')>(), useAlarmPollHealth: () => ({ state: 'ready', okAt: 1234567 }),
}))
vi.mock('./useAlarmReadiness', () => ({ useAlarmReadiness: () => ({ rows: data.channelOff ? [{ key: 'permission', state: 'red', fix: 'notificationSettings' }] : [], deviceReady: !data.channelOff, available: data.channelOff, store: {} }) }))
vi.mock('./AlarmReadiness', () => ({ AlarmReadinessRows: ({ initiallyOpen }: { initiallyOpen?: boolean }) => initiallyOpen ? <div data-testid="full-alarm-checks" /> : null }))

const c = appConfig.copy.karte
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals() })
it.each(['running', 'complete', 'folder', 'failed'] as const)('shows the current plan phase %s and probed sources', async phase => {
  vi.stubGlobal('androidBridge', {})
  data.phase = phase
  render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  expect(await screen.findByText(c.offlineScreen.weather)).toBeTruthy()
  expect(screen.getAllByText(phase === 'running' ? '40 %' : phase === 'complete' ? c.offlineScreen.readyWord : c.offlineScreen[phase]).length).toBeGreaterThan(0)
  if (phase === 'running') {
    expect(screen.getByRole('button', { name: c.offlineScreen.repick }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('heading', { name: 'Offline-Daten laden – 2 von 5' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: c.offlineScreen.pause }))
    expect(data.pause).toHaveBeenCalledOnce()
  }
  if (phase === 'complete') {
    fireEvent.click(screen.getByRole('button', { name: c.planCopy.sync }))
    fireEvent.click(screen.getByRole('button', { name: c.planCopy.show }))
    expect(data.sync).toHaveBeenCalledOnce()
    expect(data.show).toHaveBeenCalledOnce()
    const explanation = screen.getByRole('button', { name: c.offlineScreen.storageGroup })
    expect(explanation.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(explanation)
    expect(screen.getByText(/^Letzte Antwort /)).toBeTruthy()
    expect(screen.getByText(c.offlineScreen.cadence)).toBeTruthy()
  }
  if (phase === 'folder') {
    data.sync.mockClear()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: c.planCopy.sync })))
    expect(data.sync).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button', { name: c.planCopy.show })).toBeNull()
    expect(screen.getByRole('heading', { name: c.device.alarm.offlineMissing })).toBeTruthy()
    expect(screen.getByRole('button', { name: c.planCopy.pick })).toBeTruthy()
  }
  if (phase === 'failed') {
    expect(screen.getAllByText(/Datei nicht bestätigt/).length).toBeGreaterThan(0)
    expect(screen.getByRole('heading', { name: c.offlineScreen.syncFailed }).getAttribute('data-status')).toBe('warn')
    expect(screen.getByText(c.offlineScreen.failed).getAttribute('data-status')).toBe('warn')
  }
})

it('opens full alarm checks from the fix shown in Aktionen', async () => {
  data.channelOff = true
  try {
    render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
    const row = screen.getByRole('button', { name: 'Alarm Einstellungen öffnen' })
    expect(row.querySelector('[data-status="warn"]')?.textContent).toBe(c.device.alarm.openSettings)
    fireEvent.click(row)
    expect(screen.getByTestId('full-alarm-checks')).toBeTruthy()
    fireEvent.click(row)
    expect(screen.queryByTestId('full-alarm-checks')).toBeNull()
    await screen.findByText(c.offlineScreen.weather)
  } finally { data.channelOff = false }
})

it('runs a sheet retry once on the details screen and leaves ordinary opens idle', async () => {
  localStorage.setItem(setupShownKey, '1')
  data.phase = 'failed'
  data.sync.mockClear()
  render(<OfflineHost />)
  await act(async () => openOfflineScreen('retry'))
  await screen.findByRole('heading', { name: c.offlineScreen.title })
  expect(data.sync).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: c.offlineScreen.back }))
  await act(async () => openOfflineScreen())
  await screen.findByRole('heading', { name: c.offlineScreen.title })
  expect(data.sync).toHaveBeenCalledOnce()
})

it('shows setup once, opens from the native menu and consumes Android Back', async () => {
  vi.stubGlobal('Capacitor', { isNativePlatform: () => true })
  const first = render(<OfflineHost />)
  expect(await screen.findByRole('heading', { name: c.offlineScreen.setup })).toBeTruthy()
  expect(localStorage.getItem(setupShownKey)).toBe('1')
  first.unmount()
  render(<><OfflineHost /><AppMenuRows activeId={null} incidents={[]} isEditor user={{ display_name: 'Tester', color: null, role: 'editor' }}
    onSwitch={vi.fn()} onHelp={vi.fn()} onOffline={openOfflineScreen} /></>)
  expect(screen.queryByRole('main')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: c.offlineScreen.title }))
  expect(await screen.findByRole('heading', { name: c.offlineScreen.title })).toBeTruthy()
  const back = new Event('kp-native-back', { cancelable: true })
  act(() => { window.dispatchEvent(back) })
  expect(back.defaultPrevented).toBe(true)
  expect(screen.queryByRole('main')).toBeNull()
})

it.each([false, true])('offers a replacement Android folder when idle (setup %s)', async setup => {
  vi.stubGlobal('androidBridge', {})
  data.phase = 'complete'
  data.pick.mockReset().mockResolvedValue(undefined)
  render(<OfflineScreen setup={setup} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  await screen.findByRole('button', { name: c.offlineScreen.repick })
  fireEvent.click(screen.getByRole('button', { name: c.offlineScreen.repick }))
  expect(data.pick).toHaveBeenCalledOnce()
})

it('a refused map check keeps full coverage green and labels the last success as history', async () => {
  data.phase = 'running'
  publishArea({ phase: 'failed', count: 10, total: 10, bytes: 1024, last: 0, lastSuccess: 1234, checked: 5678, incomplete: true })
  render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  await screen.findByText(c.offlineScreen.weather)
  expect(screen.getByText(c.offlineScreen.notChecked)).toBeTruthy()
  expect(screen.getByText(/zuletzt geprüft/)).toBeTruthy()
  expect(screen.queryByText(c.offlineScreen.failed)).toBeNull()
})

it('keeps ready coverage green and labels the refused attempt separately from its history', async () => {
  data.phase = 'failed'; data.reason = 'manifest'; data.count = 5; data.held = 5
  publishArea({ phase: 'running', count: 1, total: 10, bytes: 0, last: 0 })
  render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  await screen.findByText(c.offlineScreen.weather)
  const row = screen.getByText(c.planCopy.plans, {selector: '.list-row-title'}).closest('.list-row')
  expect(row?.querySelector('[data-status="ready"]')).toBeTruthy()
  expect(row?.textContent).toMatch(/Abgleich fehlgeschlagen/)
  expect(row?.textContent).toMatch(/zuletzt geprüft/)
  expect(row?.textContent).not.toMatch(/aktualisiert|keine Änderungen/)
  data.reason = 'file'; data.count = 2; data.held = 2
})

it.each(['complete', 'failed'] as const)('shows offline readiness for a full folder (%s) and cached map', async phase => {
  data.phase = phase; data.reason = 'manifest'; data.count = 5; data.held = 5; data.allRegisters = true
  publishArea({ phase: 'failed', count: 4, total: 4, bytes: 2400, last: 0 })
  try {
    render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
    expect(await screen.findByRole('heading', { name: c.offlineScreen.deviceReady })).toBeTruthy()
    expect(screen.queryByRole('progressbar')).toBeNull()
  } finally { data.count = 2; data.held = 2; data.allRegisters = false; data.reason = 'file' }
})

it('keeps the guide at the alarm step when a routine sync starts on a complete device', async () => {
  data.phase = 'complete'; data.allRegisters = true; data.held = 5; data.channelOff = true
  publishArea({ count: 4, total: 4, bytes: 2400, last: 0 })
  const guide = () => <OfflineScreen setup onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />
  try {
    const view = render(guide())
    const alarm = await screen.findByRole('heading', { name: c.device.alarm.title })
    await waitFor(() => expect(alarm.closest('li')?.getAttribute('aria-current')).toBe('step'))
    data.phase = 'running'; data.count = 0; data.work = undefined
    view.rerender(guide())
    expect(screen.queryByRole('progressbar', { name: c.planCopy.plans })).toBeNull()
    expect(alarm.closest('li')?.getAttribute('aria-current')).toBe('step')
  } finally { data.count = 2; data.held = 2; data.allRegisters = false; data.channelOff = false; data.work = { items: 2, total: 100, done: 40 } }
})

it('goes on to the flight-mode check in a build without push', async () => {
  data.phase = 'complete'; data.allRegisters = true; data.held = 5
  publishArea({ count: 4, total: 4, bytes: 2400, last: 0 })
  try {
    render(<OfflineScreen setup onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
    const verify = await screen.findByRole('heading', { name: c.offlineScreen.verify })
    await waitFor(() => expect(verify.closest('li')?.getAttribute('aria-current')).toBe('step'))
  } finally { data.count = 2; data.held = 2; data.allRegisters = false }
})

it('announces completed steps and hides their decorative checks', async () => {
  data.phase = 'complete'
  render(<OfflineScreen setup onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  const name = new RegExp(c.planCopy.pick + '.*' + c.offlineScreen.stepDone)
  const folderStep = await screen.findByRole('heading', { name })
  expect(folderStep.closest('li')?.querySelector('[aria-hidden="true"] svg')).toBeTruthy()
})

it('shows change-only progress for plans and tiles', async () => {
  data.phase = 'running'
  publishArea({ phase: 'running', count: 90, total: 100, bytes: 900, last: 0, checked: 1234567, loadedBytes: 1024,
    work: { items: 10, done: 3, total: 10 } })
  render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  const plans = screen.getByRole('progressbar', { name: c.planCopy.plans }) as HTMLProgressElement
  const map = screen.getByRole('progressbar', { name: c.offlineScreen.serviceArea }) as HTMLProgressElement
  expect([plans.position, map.position]).toEqual([0.4, 0.3])
  await screen.findByText(c.offlineScreen.weather)
})

it('shows a new register date once, then unchanged after the next refresh', async () => {
  data.addressDate = '2026-12-06'
  data.allRegisters = true
  data.phase = 'complete'
  try {
    render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: /Register.*bereit/ }))
    const refresh = screen.getByRole('button', { name: c.planCopy.sync })
    fireEvent.click(refresh)
    await screen.findByText(/neuer Stand 07.12./)
    fireEvent.click(refresh)
    await screen.findByText(/Stand 07.12. · unverändert/)
  } finally { data.allRegisters = false; data.addressDate = '2026-12-06' }
})

it('checks the manifest without a percentage, progress bar or pause action', async () => {
  data.phase = 'running'; data.work = undefined
  try {
    render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
    await screen.findByText(c.offlineScreen.weather)
    expect(screen.getAllByText(c.offlineScreen.checking).length).toBeGreaterThan(0)
    expect(screen.queryByRole('progressbar', { name: c.planCopy.plans })).toBeNull()
    expect(screen.queryByRole('button', { name: c.offlineScreen.pause })).toBeNull()
  } finally { data.work = { items: 2, total: 100, done: 40 } }
})

it('in flight mode both rows show their last confirmed times and Alles stays idle', async () => {
  const link = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  data.phase = 'complete'
  data.allRegisters = true
  publishArea({ phase: 'partial', count: 10, total: 10, bytes: 1024, last: 0, lastSuccess: 7200000 })
  try {
    render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
    await screen.findByRole('heading', { name: c.device.alarm.pillDown })
    const all = screen.getByRole('button', { name: c.planCopy.sync })
    await act(async () => { fireEvent.click(all) })
    expect(all.getAttribute('aria-busy')).toBe('false')
    expect(screen.getAllByText(c.offlineScreen.offline)).toHaveLength(2)
    expect(screen.getAllByText(/letzter Stand/)).toHaveLength(2)
    expect(screen.queryByRole('progressbar')).toBeNull()
  } finally { link.mockRestore(); data.allRegisters = false }
})

it('starts the map and registers while the plan check is still pending', async () => {
  let finish = () => {}
  data.sync.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  data.nextDate = '2026-12-09'
  const map = vi.fn()
  window.addEventListener('kp-native-sync', map)
  const refresh = refreshDevice()
  try {
    expect(map).toHaveBeenCalledOnce()
    await waitFor(() => expect(data.catalogueDate).toBe(data.nextDate))
  } finally {
    finish()
    await refresh
    window.removeEventListener('kp-native-sync', map)
    data.catalogueDate = data.nextDate = '2026-12-04'
  }
})

it('clears the catalogue result on a cache fallback or an offline attempt', async () => {
  data.phase = 'complete'
  const view = render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  const all = screen.getByRole('button', { name: c.planCopy.sync })
  const check = async () => { await act(async () => { fireEvent.click(all) }) }
  try {
    await check()
    await screen.findByText(/Stand 04.12. · unverändert/)
    data.catalogueSource = 'cache'
    data.catalogueError = new TypeError('no route')
    await check()
    expect(screen.getByText(c.offlineScreen.catalogue).closest('.list-row')?.textContent).toContain(c.offlineScreen.offline)
    data.catalogueError = new DOMException('timeout', 'TimeoutError')
    await check()
    expect(screen.getByText(c.offlineScreen.catalogue).closest('.list-row')?.textContent).toContain(c.offlineScreen.notChecked)
    await waitFor(() => expect(screen.queryByText(/Stand 04.12. · unverändert/)).toBeNull())
    data.catalogueSource = 'network'
    await check()
    await screen.findByText(/Stand 04.12. · unverändert/)
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    view.rerender(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
    await check()
    await waitFor(() => expect(screen.queryByText(/Stand 04.12. · unverändert/)).toBeNull())
  } finally { data.catalogueSource = 'network'; data.catalogueError = undefined; vi.restoreAllMocks() }
})

it('compares catalogue objects even when every answer has a fresh timestamp', async () => {
  data.phase = 'complete'
  data.nextDate = '2026-12-08'
  render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  const all = screen.getByRole('button', { name: c.planCopy.sync })
  try {
    await act(async () => { fireEvent.click(all) })
    await screen.findByText(/Stand 08.12. · unverändert/)
    data.nextObjects = ['one']
    await act(async () => { fireEvent.click(all) })
    await screen.findByText(/neuer Stand 08.12./)
  } finally {
    data.catalogueDate = data.nextDate = '2026-12-04'
    data.objects = data.nextObjects = []
  }
})

it.each([[999, 99], [1000, undefined], [1400, undefined]])('bounds progress for %i of 1000 bytes', async (done, percent) => {
  data.phase = 'running'
  const previous = data.work
  data.work = { items: 2, total: 1000, done }
  try {
    render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
    const row = (await screen.findByText(c.planCopy.plans)).closest('.list-row')
    expect(row?.querySelector('.list-row-end')?.textContent).toBe(percent == null ? c.offlineScreen.checking : percent + ' %')
    expect(!!row?.querySelector('progress')).toBe(percent != null)
  } finally { data.work = previous }
})

it('shows the calendar year of a check from a different day', async () => {
  data.phase = 'complete'
  const checked = new Date(2020, 8, 12, 10).getTime()
  publishArea({ phase: 'complete', total: 1, count: 1, bytes: 10, last: checked, checked })
  render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  expect((await screen.findByText(c.offlineScreen.serviceArea)).closest('.list-row')?.textContent).toContain('2020')
})

it('limits the displayed plan count when the manifest shrinks', async () => {
  data.phase = 'running'
  const previous = data.held
  data.held = 6
  try {
    render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
    expect(await screen.findByText(/^5 von 5$/)).toBeTruthy()
  } finally { data.held = previous }
})

it('leaves the history and status dot empty before the first check', async () => {
  data.phase = 'complete'
  publishArea({ total: 0, count: 0, bytes: 0, last: 0, checked: 0 })
  render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  const row = (await screen.findByText(c.offlineScreen.serviceArea)).closest('.list-row')
  expect(row?.querySelector('i[data-status]')?.textContent).toBe('')
  expect(row?.querySelector('.list-row-sub')?.textContent).toBe('')
})

it('shows pending coverage after checking an empty map area', async () => {
  data.phase = 'complete'
  publishArea({ phase: 'complete', total: 0, count: 0, bytes: 0, last: 0 })
  render(<OfflineScreen setup={false} onClose={vi.fn()} onSetup={vi.fn()} onDetails={vi.fn()} />)
  const row = (await screen.findByText(c.offlineScreen.serviceArea)).closest('.list-row')
  expect(row?.querySelector('.list-row-end')?.textContent).toBe(c.offlineScreen.pending)
})
