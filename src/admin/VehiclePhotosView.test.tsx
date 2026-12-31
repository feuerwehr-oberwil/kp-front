// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const apiGet = vi.fn()
const apiUpload = vi.fn()
const apiDelete = vi.fn()
vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<typeof import('../lib/api')>('../lib/api')
  return { ...actual, apiGet: (p: string) => apiGet(p), apiUpload: (p: string, f: FormData, m?: string) => apiUpload(p, f, m), apiDelete: (p: string) => apiDelete(p) }
})
vi.mock('./ConfigContext', () => ({
  useConfig: () => ({ draft: { fleet: { vehicles: [{ id: 'rw', label: 'RW' }] } } }),
  getPath: (o: Record<string, Record<string, unknown>>, [a, b]: string[]) => o[a]?.[b],
}))

import { ApiError } from '../lib/api'
import { VehiclePhotosView } from './VehiclePhotosView'
import { appConfig } from './adminAppConfig'

const C = appConfig.copy.admin.vehiclePhotos
const doc = {
  schema: 'vehicle-inventory/1', id: 'rw', label: 'RW', sides: [{ id: 'links', label: 'Links', w: 2000, h: 1000 }],
  places: [{ label: 'Rolladen vorne', items: [{ label: 'Tauchpumpe', qty: '1' }] }],
}
/** the documents saved, in order */
const saved = async () => Promise.all(apiUpload.mock.calls.filter(([p]) => String(p).endsWith('inventory%3Arw'))
  .map(async ([, form]) => JSON.parse(await ((form as FormData).get('file') as Blob).text())))
const board = () => {
  const svg = document.querySelector('.adm-vp-board')!
  svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 500 }) as DOMRect
  return svg
}

/** a frame over the photo: [0.1, 0.2, 0.4, 0.6] */
const drawFrame = () => {
  fireEvent.pointerDown(board(), { clientX: 100, clientY: 100 })
  fireEvent.pointerUp(board(), { clientX: 500, clientY: 400 })
}

beforeEach(() => {
  vi.clearAllMocks()
  apiUpload.mockResolvedValue({ current_version: 2 })
  apiDelete.mockResolvedValue(undefined)
  apiGet.mockImplementation(async (p: string) => (p === '/api/reference' ? ['rw', 'rw:links'].map((id) => ({ id: `inventory:${id}`, current_version: 1, updated_at: '2026-12-22T14:00:00Z' })) : doc))
})
afterEach(cleanup)

it('frames a compartment by a drag, points at a tool by a tap, and saves both', async () => {
  render(<VehiclePhotosView />)
  fireEvent.click(await screen.findByText('Rolladen vorne'))
  fireEvent.pointerDown(board(), { clientX: 100, clientY: 50 })
  fireEvent.pointerUp(board(), { clientX: 104, clientY: 51 }) // a slip is no frame
  expect(await saved()).toHaveLength(0)
  fireEvent.pointerDown(board(), { clientX: 500, clientY: 400 })
  fireEvent.pointerUp(board(), { clientX: 100, clientY: 100 }) // drawn from any corner
  await waitFor(async () => expect((await saved())[0]?.places[0]).toMatchObject({ side: 'links', frame: [0.1, 0.2, 0.4, 0.6] }))

  // framing stays in the list, ready for the next compartment; its row now opens its tools
  expect(screen.queryByText('Tauchpumpe')).toBeNull()
  fireEvent.click(screen.getByText('Rolladen vorne'))
  fireEvent.click(screen.getByText('Tauchpumpe'))
  fireEvent.pointerDown(board(), { clientX: 500, clientY: 250 }) // the middle of the enlarged compartment
  await waitFor(async () => expect(await saved()).toHaveLength(2))
  const [x, y] = (await saved())[1].places[0].items[0].at
  expect(x).toBeCloseTo(0.3, 1)
  expect(y).toBeCloseTo(0.5, 1)

  fireEvent.click(screen.getByText(C.undo))
  await waitFor(async () => expect((await saved())[2]?.places[0].items[0].at).toBeUndefined())
})

it('keeps what was framed while a photo was still uploading', async () => {
  let done = (_: unknown) => {}
  apiUpload.mockImplementation((p: string) => (p.endsWith('inventory%3Arw') ? Promise.resolve({}) : new Promise((r) => { done = r })))
  vi.stubGlobal('createImageBitmap', async () => ({ width: 400, height: 200 }))
  render(<VehiclePhotosView />)
  await screen.findByText('Rolladen vorne')
  fireEvent.change(document.querySelector('.adm-vp-sides input[type="file"]')!, { target: { files: [new File(['x'], 'heck.jpg', { type: 'image/jpeg' })] } })
  fireEvent.click(await screen.findByRole('button', { name: C.sideRear }))
  await waitFor(() => expect(apiUpload).toHaveBeenCalledTimes(1))
  fireEvent.click(screen.getByText('Rolladen vorne'))
  drawFrame()
  done({})
  await waitFor(async () => expect((await saved())[1]).toMatchObject({ sides: [{ id: 'links' }, { label: C.sideRear, w: 400, h: 200 }], places: [{ frame: [0.1, 0.2, 0.4, 0.6] }] }))
  vi.unstubAllGlobals()
})

it('takes one photo at a time, and keeps a refused change for the next visit', async () => {
  let done = (_: unknown) => {}
  apiUpload.mockImplementation((p: string) => (p.endsWith('inventory%3Arw') ? Promise.reject(new Error('down')) : new Promise((r) => { done = r })))
  vi.stubGlobal('createImageBitmap', async () => ({ width: 400, height: 200 }))
  const first = render(<VehiclePhotosView />)
  await screen.findByText('Rolladen vorne')
  fireEvent.change(document.querySelector('.adm-vp-sides input[type="file"]')!, { target: { files: [new File(['x'], 'heck.jpg', { type: 'image/jpeg' })] } })
  fireEvent.click(await screen.findByRole('button', { name: C.sideRear }))
  await waitFor(() => expect(document.querySelector<HTMLButtonElement>('.adm-vp-add')!.disabled).toBe(true))
  done({})
  await waitFor(() => expect(document.querySelector<HTMLButtonElement>('.adm-vp-add')!.disabled).toBe(false))
  await waitFor(async () => expect(await saved()).toHaveLength(1))
  await waitFor(() => expect(screen.queryByText(C.saving)).toBeNull())
  first.unmount()
  apiUpload.mockClear().mockResolvedValue({ current_version: 2 })
  render(<VehiclePhotosView />)
  await waitFor(async () => expect((await saved())[0]?.sides).toHaveLength(2))
  vi.unstubAllGlobals()
})

it('a photo that did not go up stays with its side, also after the page is left', async () => {
  apiUpload.mockRejectedValue(new Error('down'))
  vi.stubGlobal('createImageBitmap', async () => ({ width: 400, height: 200 }))
  const first = render(<VehiclePhotosView />)
  await screen.findByText('Rolladen vorne')
  fireEvent.change(document.querySelector('.adm-vp-sides input[type="file"]')!, { target: { files: [new File(['x'], 'heck.jpg', { type: 'image/jpeg' })] } })
  fireEvent.click(await screen.findByRole('button', { name: C.sideRear }))
  await screen.findByRole('button', { name: appConfig.copy.admin.common.retry })
  first.unmount()
  // it had arrived, only its answer got lost: the server refuses a photo it has
  apiUpload.mockImplementation(async (p: string) => { if (!p.endsWith('inventory%3Arw')) throw new ApiError(409, 'Dieses Foto ist schon gespeichert'); return { current_version: 2 } })
  render(<VehiclePhotosView />)
  fireEvent.click(await screen.findByRole('button', { name: appConfig.copy.admin.common.retry }))
  await waitFor(async () => expect((await saved())[0]?.sides).toMatchObject([{ id: 'links' }, { label: C.sideRear }]))
  // the first try may have arrived: the second one goes to the same place
  const photos = apiUpload.mock.calls.map(([p]) => String(p)).filter((p) => !p.endsWith('inventory%3Arw'))
  expect(photos).toHaveLength(2)
  expect(photos[1]).toBe(photos[0])
  expect(screen.queryByRole('button', { name: appConfig.copy.admin.common.retry })).toBeNull()
  vi.unstubAllGlobals()
})

it('stores a new picture of a side beside the old one, so that there is a way back', async () => {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 400, height: 200 }))
  render(<VehiclePhotosView />)
  fireEvent.click(await screen.findByText('Rolladen vorne'))
  drawFrame()
  fireEvent.click(screen.getByRole('button', { name: 'Links', expanded: false }))
  fireEvent.click(await screen.findByText(C.replacePhoto))
  fireEvent.change(document.querySelector('.adm-vp-sides input[type="file"]')!, { target: { files: [new File(['x'], 'neu.jpg', { type: 'image/jpeg' })] } })
  await waitFor(async () => expect(await saved()).toHaveLength(2))
  const [before, after] = await saved()
  const id = after.sides[0].id
  expect(id).not.toBe('links')
  expect(apiUpload).toHaveBeenCalledWith(`/api/reference/inventory%3Arw%3A${id}`, expect.anything(), 'PUT')
  expect(after).toEqual({ ...before, sides: [{ id, label: 'Links', w: 400, h: 200 }], places: [{ ...before.places[0], side: id }] })
  fireEvent.click(screen.getByText(C.undo))
  await waitFor(async () => expect((await saved())[2]).toEqual(before))
  vi.unstubAllGlobals()
})

it('stays on the photo of the picked compartment when its new picture is taken back', async () => {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 400, height: 200 }))
  const two = { ...doc, sides: [...doc.sides, { id: 'rechts', label: 'Rechts', w: 2000, h: 1000 }], places: [{ ...doc.places[0], side: 'rechts', frame: [0.1, 0.2, 0.4, 0.6] }] }
  apiGet.mockImplementation(async (p: string) => (p === '/api/reference' ? [{ id: 'inventory:rw', current_version: 1, updated_at: '2026-12-22T14:00:00Z' }] : two))
  render(<VehiclePhotosView />)
  fireEvent.click(await screen.findByText('Rechts'))
  fireEvent.click(screen.getByText('Rolladen vorne'))
  fireEvent.click(screen.getByRole('button', { name: 'Rechts', expanded: false }))
  fireEvent.click(await screen.findByText(C.replacePhoto))
  fireEvent.change(document.querySelector('.adm-vp-sides input[type="file"]')!, { target: { files: [new File(['x'], 'neu.jpg', { type: 'image/jpeg' })] } })
  fireEvent.click(await screen.findByText(C.undo))
  expect(screen.getByRole('img', { name: 'RW, Rechts' })).toBeTruthy()
  vi.unstubAllGlobals()
})

it('asks before a vehicle is deleted, and takes its photos with it', async () => {
  render(<VehiclePhotosView />)
  await screen.findByText('Rolladen vorne')
  fireEvent.click(screen.getByRole('button', { name: C.vehicleMenu }))
  fireEvent.click(await screen.findByText(C.removeVehicle))
  const sheet = within(await screen.findByRole('dialog'))
  expect(apiDelete).not.toHaveBeenCalled()
  fireEvent.click(sheet.getByText(appConfig.copy.admin.common2.remove))
  await waitFor(() => expect(apiDelete).toHaveBeenCalledWith('/api/reference/inventory/rw'))
  expect(await screen.findByText(C.none)).toBeTruthy()
})

it('keeps a change on screen when it could not be saved, and sends it again', async () => {
  apiUpload.mockRejectedValueOnce(new Error('offline'))
  render(<VehiclePhotosView />)
  fireEvent.click(await screen.findByText('Rolladen vorne'))
  drawFrame()
  fireEvent.click(await screen.findByText(appConfig.copy.admin.common.retry))
  await screen.findByText(C.saved)
  expect((await saved())[1].places[0].frame).toBeTruthy()
})

it('sends a change that could not be saved along with the next one, on another vehicle', async () => {
  apiGet.mockImplementation(async (p: string) => (p === '/api/reference'
    ? ['rw', 'rw:links', 'tlf', 'tlf:links'].map((id) => ({ id: `inventory:${id}`, current_version: 1, updated_at: '2026-12-22T14:00:00Z' }))
    : p.includes('tlf') ? { ...doc, id: 'tlf', label: 'TLF' } : doc))
  apiUpload.mockRejectedValueOnce(new Error('offline'))
  render(<VehiclePhotosView />)
  fireEvent.click(await screen.findByText('Rolladen vorne'))
  drawFrame()
  await screen.findByText(appConfig.copy.admin.common.retry)
  fireEvent.click(screen.getByText('TLF'))
  fireEvent.click(await screen.findByText('Rolladen vorne'))
  drawFrame()
  await screen.findByText(C.saved)
  expect(apiUpload.mock.calls.map(([p]) => String(p).split('%3A')[1])).toEqual(['rw', 'rw', 'tlf'])
})

/** «Inventarliste einlesen» with these sheets; answers the preview */
const readExcel = async (sheets: { title: string; places: unknown[] }[]) => {
  apiUpload.mockImplementation(async (p: string) => (p === '/api/station-workbook/inventory' ? sheets : {}))
  fireEvent.change(document.querySelector('input[accept=".xlsx"]')!, { target: { files: [new File(['x'], 'inventar.xlsx')] } })
  return within(await screen.findByRole('dialog'))
}

it('shows what the Excel would change, saves only the ticked sheets, and takes them back', async () => {
  render(<VehiclePhotosView />)
  await screen.findByText('Rolladen vorne')
  const sheet = await readExcel([
    { title: 'RW 2026', places: [{ label: 'Rolladen vorne', items: [{ label: 'Tauchpumpe', qty: '1' }, { label: 'Seil', qty: '2' }] }] },
    { title: 'RW', places: [{ label: 'Kopie', items: [{ label: 'Seil' }] }] },
  ])
  expect(sheet.getAllByText(`${C.added} Seil`)).toHaveLength(2)
  // two sheets for one vehicle: the first counts until somebody ticks the other
  expect(sheet.getAllByRole('checkbox').map((c) => (c as HTMLInputElement).checked)).toEqual([true, false])
  expect(await saved()).toHaveLength(0)
  fireEvent.click(sheet.getByText(C.importConfirm))
  await waitFor(async () => expect((await saved())[0]?.places[0].items).toHaveLength(2))
  fireEvent.click(screen.getByText(C.undo))
  await waitFor(async () => expect((await saved())[1]).toEqual(doc))
})

it('takes a first import back, too', async () => {
  apiGet.mockResolvedValue([])
  render(<VehiclePhotosView />)
  await screen.findByText(C.none)
  const sheet = await readExcel([{ title: 'RW', places: doc.places }])
  fireEvent.click(sheet.getByText(C.importConfirm))
  await screen.findByText('Rolladen vorne')
  fireEvent.click(screen.getByText(C.undo))
  await waitFor(() => expect(apiDelete).toHaveBeenCalledWith('/api/reference/inventory/rw'))
  expect(screen.getByText(C.none)).toBeTruthy()
  expect(await saved()).toHaveLength(1)
})

it('lets go of the picked compartment when an import changes the list', async () => {
  render(<VehiclePhotosView />)
  fireEvent.click(await screen.findByText('Rolladen vorne'))
  const sheet = await readExcel([{ title: 'RW', places: [{ label: 'Heck', items: [{ label: 'Seil' }] }, ...doc.places] }])
  fireEvent.click(sheet.getByText(C.importConfirm))
  await screen.findByText('Heck')
  expect(screen.getByText(C.hintPick)).toBeTruthy()
  drawFrame()
  const lists = await saved()
  expect(lists[lists.length - 1].places.some((p: { frame?: unknown }) => p.frame)).toBe(false)
})
