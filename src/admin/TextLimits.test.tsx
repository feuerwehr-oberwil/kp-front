// @vitest-environment jsdom
import { render, screen, cleanup, act, fireEvent, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The Station boxes with a schema length (configGuards · TEXT_MAX_LENGTH). The config is one
// document with an autosave, so a value the API refuses for its length would stop every Station
// page from saving. Each box carries the bound as `maxLength`, which holds typing and pasting to
// it in a browser; jsdom does not enforce it, so what is typed past it here is what a chip or a
// derived Kennung could produce — and it must stay in the form, unsent.

const { apiGet, apiPut } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn() }))
vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<typeof import('../lib/api')>('../lib/api')
  return { ...actual, apiGet, apiPut }
})

import { ConfigProvider } from './ConfigContext'
import { ObjectCategoriesCard } from './ObjectCategoriesCard'
import { appConfig } from './adminAppConfig'
import type { DeploymentConfig } from '../lib/deploymentConfig'

const STATION = {
  version: 'v1',
  map: { objectCategories: [] },
  report: { reversePrintOrder: true, links: [], partnerOrgs: [] },
  objectVisits: { proposalFields: [] },
}

const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(1200) })
/** The most recent PUT body. */
const sent = () => apiPut.mock.calls[apiPut.mock.calls.length - 1]?.[1] as DeploymentConfig | undefined
const type = (el: Element, value: string) => act(async () => { fireEvent.change(el, { target: { value } }) })
const box = (placeholder: string) => screen.getByPlaceholderText(placeholder) as HTMLInputElement

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  apiGet.mockReset().mockResolvedValue(structuredClone(STATION))
  apiPut.mockReset().mockImplementation(async (_p: string, body: unknown) => body)
})
afterEach(() => { cleanup(); vi.useRealTimers() })

async function mount(node: React.ReactNode, add: string) {
  await act(async () => { render(<ConfigProvider>{node}</ConfigProvider>) })
  const button = await waitFor(() => screen.getByRole('button', { name: add }))
  fireEvent.click(button)
}

describe('map.objectCategories — the plan modules of a colour rule', () => {
  const M = appConfig.copy.admin.map

  it('holds each module glob to 60 characters', async () => {
    await mount(<ObjectCategoriesCard />, M.catAdd)
    await type(box(M.catNamePlaceholder), 'Photovoltaik')
    await type(box(M.catModulesPlaceholder), `modul5-pv*, ${'m'.repeat(70)}`)
    await settle()
    expect(sent()?.map?.objectCategories?.[0]?.match?.modules).toEqual(['modul5-pv*', 'm'.repeat(60)])
  })

  it('cuts by character, never through one', async () => {
    await mount(<ObjectCategoriesCard />, M.catAdd)
    await type(box(M.catNamePlaceholder), 'Photovoltaik')
    await type(box(M.catModulesPlaceholder), `${'m'.repeat(59)}🚒x`)
    await settle()
    expect(sent()?.map?.objectCategories?.[0]?.match?.modules).toEqual([`${'m'.repeat(59)}🚒`])
  })
})

// …and a row held for its length said nothing: it stayed in the form and out of the save.
// Owner pick 27.11.2026: a STORED row past its bound refuses every save of the config until it
// is fixed (useStoredRows), so its line says that – a row being typed keeps «not saved like this».
describe('a row held for its length names the limit', () => {
  const M = appConfig.copy.admin.map
  const line = (label: string, n: number) => screen.queryByText(`${label}: höchstens ${n} Zeichen – so wird der Eintrag nicht gespeichert.`)
  const storedLine = (label: string, n: number) =>
    screen.queryByText(`${label}: höchstens ${n} Zeichen – bitte kürzen oder die Zeile löschen. Bis dahin werden keine Einstellungen gespeichert.`)

  // the name derives a short id and the box cuts each glob, so only a stored rule can be past one
  describe('Objektfarben', () => {
    it('says under a stored rule with a module glob past 60 that no settings save', async () => {
      const rule = { id: 'pv', label: 'Photovoltaik', color: '#f59e0b', match: { modules: ['m'.repeat(61)] } }
      apiGet.mockResolvedValue({ ...structuredClone(STATION), map: { objectCategories: [rule] } })
      await act(async () => { render(<ConfigProvider><ObjectCategoriesCard /></ConfigProvider>) })
      await waitFor(() => expect(storedLine(M.catModules, 60)).not.toBeNull())
      expect(line(M.catModules, 60)).toBeNull()
      // …also beside another reason the edit gives the rule, once the glob fits
      await type(screen.getByPlaceholderText(M.catModulesPlaceholder), 'm'.repeat(60))
      expect(storedLine(M.catModules, 60)).toBeNull()
      await type(screen.getByLabelText(M.catColorHex), 'rot')
      expect(screen.getByText(M.catBadColor)).toBeTruthy()
      expect(storedLine(M.catModules, 60)).not.toBeNull()
    })
  })
})

// Sweep 25.11.2026 (config-keep-row): the server serves a stored row past its bound as stored
// (#813), and an edit of ANOTHER row of its list saved the list without it. It stays in the save
// as stored – the server then refuses the save – until the admin shortens or deletes it.
describe('a stored row past its bound stays in the save', () => {
  const M = appConfig.copy.admin.map
  const remove = async (label: string, i: number) => {
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: label })[i]) })
    await act(async () => { fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: label })) })
  }
  /** The body of a PUT made after this call – never one sent before it. */
  const nextPut = async () => {
    const before = apiPut.mock.calls.length
    await settle()
    expect(apiPut.mock.calls.length).toBeGreaterThan(before)
    return sent()
  }

  describe('Objektfarben', () => {
    const long = { id: 'pv', label: 'Photovoltaik', color: '#f59e0b', match: { modules: ['m'.repeat(61)] } }
    const ok = { id: 'rest', label: 'Rest', color: '#64748b', match: { kinds: ['objekt'] } }
    const names = () => screen.getAllByPlaceholderText(M.catNamePlaceholder)
    const modules = () => screen.getAllByPlaceholderText(M.catModulesPlaceholder)[0] as HTMLInputElement
    beforeEach(() => { apiGet.mockResolvedValue(structuredClone({ ...STATION, map: { objectCategories: [long, ok] } })) })

    it('keeps the stored rule through an edit of another one', async () => {
      await act(async () => { render(<ConfigProvider><ObjectCategoriesCard /></ConfigProvider>) })
      await type((await waitFor(names))[1], 'Andere')
      expect((await nextPut())?.map?.objectCategories).toEqual([long, { ...ok, id: 'andere', label: 'Andere' }])
    })

    it('saves it once shortened', async () => {
      await act(async () => { render(<ConfigProvider><ObjectCategoriesCard /></ConfigProvider>) })
      await waitFor(names)
      await type(modules(), 'm'.repeat(60))
      expect((await nextPut())?.map?.objectCategories).toEqual([{ ...long, match: { modules: ['m'.repeat(60)] } }, ok])
    })

    it('saves the list without it once deleted while still too long', async () => {
      await act(async () => { render(<ConfigProvider><ObjectCategoriesCard /></ConfigProvider>) })
      await waitFor(names)
      await remove(M.catRemove, 0)
      expect((await nextPut())?.map?.objectCategories).toEqual([ok])
    })

    it('keeps an untouched glob with a line break as stored, which the box shows without it', async () => {
      const glob = `${'a'.repeat(30)}\n${'a'.repeat(30)}`
      const stored = { ...long, match: { modules: [glob, 'kurz'] } }
      apiGet.mockResolvedValue(structuredClone({ ...STATION, map: { objectCategories: [stored, ok] } }))
      await act(async () => { render(<ConfigProvider><ObjectCategoriesCard /></ConfigProvider>) })
      await waitFor(names)
      // what a browser hands the handler: the text as shown, line break gone
      await type(modules(), `${'a'.repeat(60)}, kurz2`)
      await type(names()[1], 'Andere')
      expect((await nextPut())?.map?.objectCategories?.[0]).toEqual(stored)
    })

    it('takes the padding the admin removes from a stored glob', async () => {
      const stored = { ...long, match: { modules: [`${'a'.repeat(61)} `, 'kurz'] } }
      apiGet.mockResolvedValue(structuredClone({ ...STATION, map: { objectCategories: [stored, ok] } }))
      await act(async () => { render(<ConfigProvider><ObjectCategoriesCard /></ConfigProvider>) })
      await waitFor(names)
      expect(modules().value).toBe(`${'a'.repeat(61)} , kurz`)
      await type(modules(), `${'a'.repeat(61)}, kurz`)
      expect(modules().value).toBe(`${'a'.repeat(61)}, kurz`)
    })

    it('never cuts a stored glob: an edit of the box keeps it, shortening it is the admin\'s', async () => {
      const stored = { ...long, match: { modules: ['modul5-pv*', 'm'.repeat(70)] } }
      apiGet.mockResolvedValue(structuredClone({ ...STATION, map: { objectCategories: [stored, ok] } }))
      await act(async () => { render(<ConfigProvider><ObjectCategoriesCard /></ConfigProvider>) })
      await waitFor(names)
      await type(modules(), `modul6-pv*, ${'m'.repeat(70)}`)
      await type(names()[1], 'Andere')
      expect(modules().value).toBe(`modul6-pv*, ${'m'.repeat(70)}`)
      expect((await nextPut())?.map?.objectCategories?.[0]).toEqual(stored)
      await type(modules(), `modul6-pv*, ${'m'.repeat(70)}*`)
      expect(modules().value).toBe(`modul6-pv*, ${'m'.repeat(70)}*`)
      // a comma typed into it leaves a fragment still past the cap – not cut either
      await type(modules(), `modul6-pv*, m,${'m'.repeat(69)}*`)
      expect(modules().value).toBe(`modul6-pv*, m, ${'m'.repeat(69)}*`)
      await type(modules(), `modul6-pv*, ${'m'.repeat(69)}`)
      expect(modules().value).toBe(`modul6-pv*, ${'m'.repeat(69)}`)
      await type(names()[1], 'Andere 2')
      expect((await nextPut())?.map?.objectCategories?.[0]).toEqual(stored)
    })
  })
})

// Lead review of #834 (S4): rows are keyed by index, so an armed «Löschen?» stayed at its index
// when the rows moved and deleted the row that came there.
describe('an armed delete never lands on another row', () => {
  const M = appConfig.copy.admin.map
  const asked = () => screen.queryAllByRole('alertdialog')
  const click = (el: Element) => act(async () => { fireEvent.click(el) })

  it('Objektfarben: a move drops it', async () => {
    const rule = (id: string) => ({ id, label: id, color: '#64748b', match: { kinds: ['objekt'] } })
    apiGet.mockResolvedValue(structuredClone({ ...STATION, map: { objectCategories: [rule('a'), rule('b')] } }))
    await act(async () => { render(<ConfigProvider><ObjectCategoriesCard /></ConfigProvider>) })
    await click((await waitFor(() => screen.getAllByRole('button', { name: M.catRemove })))[0])
    expect(asked()).toHaveLength(1)
    await click(screen.getAllByRole('button', { name: M.catDown })[0])
    expect(asked()).toHaveLength(0)
  })

})
