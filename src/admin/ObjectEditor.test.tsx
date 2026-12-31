// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ObjectWithPlans } from '../lib/incidents'
import { clearAllDrafts } from '../lib/draftKeep'

vi.mock('../lib/incidents', async (orig) => ({ ...await orig<typeof import('../lib/incidents')>(), saveObject: vi.fn() }))
vi.mock('./stationDataApi', async (orig) => ({ ...await orig<typeof import('./stationDataApi')>(), saveObject: vi.fn() }))
vi.mock('../lib/api', async (orig) => ({ ...await orig<typeof import('../lib/api')>(), apiGet: vi.fn(() => new Promise(() => {})) }))

const { ObjectEditor } = await import('./ObjectEditor')
const { appConfig } = await import('./adminAppConfig')
const save = vi.mocked((await import('./stationDataApi')).saveObject ?? (await import('../lib/incidents') as never as { saveObject: never }).saveObject)
const object = { id: 'o1', name: 'ARA Birsig', address: 'Weg 1', lat: 47.5, lng: 7.55, outline: 'auto', plans: [] } as unknown as ObjectWithPlans

afterEach(() => { cleanup(); clearAllDrafts() })

it('a refused save keeps the text for the next visit and offers itself again', async () => {
  save.mockRejectedValueOnce(new TypeError('Failed to fetch') as never)
  const first = render(<ObjectEditor object={object} onChanged={() => {}} plans={() => null} />)
  const field = screen.getByDisplayValue('ARA Birsig')
  fireEvent.change(field, { target: { value: 'ARA Birsig Süd' } })
  fireEvent.blur(field)
  await screen.findByRole('button', { name: appConfig.copy.admin.common.retry })
  first.unmount()

  save.mockImplementation(async (_id: string, body: object) => ({ ...object, ...body }) as never)
  render(<ObjectEditor object={object} onChanged={() => {}} plans={() => null} />)
  expect(screen.getByDisplayValue('ARA Birsig Süd')).toBeTruthy()
  await waitFor(() => expect(save).toHaveBeenLastCalledWith('o1', expect.objectContaining({ name: 'ARA Birsig Süd' })), { timeout: 3000 })
})

it('keeps what was typed while a refused save was on its way, also after the page is left', async () => {
  let refuse = (_: Error) => {}
  save.mockImplementationOnce((() => new Promise((_, no) => { refuse = no })) as never)
  const first = render(<ObjectEditor object={object} onChanged={() => {}} plans={() => null} />)
  const field = screen.getByDisplayValue('ARA Birsig')
  fireEvent.change(field, { target: { value: 'ARA Birsig Süd' } })
  fireEvent.blur(field)
  fireEvent.change(field, { target: { value: 'ARA Birsig Südost' } })
  first.unmount()
  await act(async () => refuse(new TypeError('Failed to fetch')))
  render(<ObjectEditor object={object} onChanged={() => {}} plans={() => null} />)
  expect(screen.getByDisplayValue('ARA Birsig Südost')).toBeTruthy()
})

it('a refused creation comes back with its key and its text', async () => {
  save.mockRejectedValueOnce(new TypeError('Failed to fetch') as never)
  const C = appConfig.copy.admin.objects
  const first = render(<ObjectEditor object={null} onChanged={() => {}} />)
  const [key, name] = screen.getAllByRole<HTMLInputElement>('textbox')
  fireEvent.change(key, { target: { value: 'ara-birsig' } })
  fireEvent.change(name, { target: { value: 'ARA Birsig' } })
  const create = screen.getByRole<HTMLButtonElement>('button', { name: C.create })
  await waitFor(() => expect(create.disabled).toBe(false))
  await act(async () => { fireEvent.click(create) })
  first.unmount()
  render(<ObjectEditor object={null} onChanged={() => {}} />)
  expect(screen.getAllByRole<HTMLInputElement>('textbox').slice(0, 2).map((i) => i.value)).toEqual(['ara-birsig', 'ARA Birsig'])
})
