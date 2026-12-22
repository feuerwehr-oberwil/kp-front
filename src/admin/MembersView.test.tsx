// @vitest-environment jsdom
import { act, render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// What this pins is the reason the Rolle stopped being a dropdown: it defaulted to «Betrachter»,
// which reads as a filled-in field rather than an open question, and a tester created three crew
// accounts that all came out read-only — discovered only when somebody could not write during an
// incident. So: no default, «Anlegen» refuses until the question is answered, and the answer is
// what actually reaches the server.

const { apiGet, apiPost, apiPatch, ApiError } = vi.hoisted(() => {
  class ApiError extends Error {
    status: number
    detail: string
    constructor(status: number, detail: string) { super(detail); this.status = status; this.detail = detail }
  }
  return { apiGet: vi.fn(), apiPost: vi.fn(), apiPatch: vi.fn(), ApiError }
})
vi.mock('../lib/api', () => ({ apiGet, apiPost, apiPatch, ApiError }))

import { MembersView } from './MembersView'
import { appConfig } from './adminAppConfig'

const C = appConfig.copy.admin.members
const Cc = appConfig.copy.admin.common2

const EXISTING = {
  id: 'u1',
  username: 'fu',
  display_name: 'Führungsunterstützung',
  role: 'editor' as const,
  color: '#c0392b',
  is_active: true,
  created_at: '2026-08-01T10:00:00Z',
  last_login: null,
  el_view_default: false,
}

beforeEach(() => {
  vi.clearAllMocks()
  apiGet.mockResolvedValue([EXISTING])
  apiPost.mockResolvedValue({})
})
afterEach(cleanup)

/** Render and let the mocked user list land INSIDE act(), so React has rendered the rows AND run
 *  their effects before the test touches anything. Waiting for a row's text is not enough: that
 *  update lands outside act, its commit shows the text at once, but the effects it scheduled run
 *  a task later — and under a loaded full suite the click below came first. Base UI's row menu is
 *  not wired up until those effects have run, so the click was swallowed and «Bearbeiten» never
 *  appeared (CI and local full runs since 20.09.2026, never the file alone). */
const renderMembers = async () => {
  render(<MembersView />)
  await act(() => apiGet.mock.results[0].value)
}

/** Open the add-member form and fill everything EXCEPT the role. */
const fillFormWithoutRole = async () => {
  await renderMembers()
  expect(screen.getByText('fu')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: C.add }))
  const inputs = document.querySelectorAll<HTMLInputElement>('.adm-members-addbox .adm-input')
  fireEvent.change(inputs[0], { target: { value: 'kunz' } })
  fireEvent.change(inputs[1], { target: { value: 'Kunz Bea' } })
  // the PIN field is the mono input in the second row
  const pin = screen.getByPlaceholderText('••••••')
  fireEvent.change(pin, { target: { value: '481592' } })
}

const createBtn = () => screen.getByRole('button', { name: Cc.create })

describe('Mitglied anlegen — die Rolle ist eine Frage, keine Voreinstellung', () => {
  it('keeps «Anlegen» disabled until a role is chosen, and names why', async () => {
    await fillFormWithoutRole()

    expect((createBtn() as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(C.rolePickFirst)).toBeTruthy()
    // neither card starts selected
    expect(screen.getAllByRole('radio').every((r) => r.getAttribute('aria-checked') === 'false')).toBe(true)

    fireEvent.click(screen.getByRole('radio', { name: new RegExp(appConfig.copy.roles.editor) }))

    expect((createBtn() as HTMLButtonElement).disabled).toBe(false)
    expect(screen.queryByText(C.rolePickFirst)).toBeNull()
  })

  it('sends the CHOSEN role — «Bearbeiter» does not silently become a viewer', async () => {
    await fillFormWithoutRole()
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(appConfig.copy.roles.editor) }))
    fireEvent.click(createBtn())

    await waitFor(() => expect(apiPost).toHaveBeenCalled())
    expect(apiPost.mock.calls[0][0]).toBe('/api/auth/users')
    expect((apiPost.mock.calls[0][1] as { role: string }).role).toBe('editor')
  })

  it('sends viewer when viewer is the card that was picked', async () => {
    await fillFormWithoutRole()
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(appConfig.copy.roles.viewer) }))
    fireEvent.click(createBtn())

    await waitFor(() => expect(apiPost).toHaveBeenCalled())
    expect((apiPost.mock.calls[0][1] as { role: string }).role).toBe('viewer')
  })
})

// Die Rolle in der Tabelle stand jahrelang auf einem binären Ternär ohne `el`-Zweig: JEDER
// Einsatzleiter las sich als «Betrachter» — auf genau der Seite, auf der man nachschaut, warum
// jemand nichts schreiben darf.
describe('die Rolle in der Tabelle', () => {
  it('nennt einen Einsatzleiter «Einsatzleiter»', async () => {
    apiGet.mockResolvedValue([{ ...EXISTING, id: 'u3', username: 'el1', display_name: 'Meier El', role: 'el' }])
    await renderMembers()

    expect(screen.getByText('el1')).toBeTruthy()
    expect(document.querySelector('.adm-members-role')?.textContent).toBe(appConfig.copy.roles.el)
    expect(screen.queryByText(appConfig.copy.roles.viewer)).toBeNull()
  })

  it('unterscheidet Bearbeiter und Betrachter weiterhin', async () => {
    apiGet.mockResolvedValue([
      EXISTING,
      { ...EXISTING, id: 'u2', username: 'kunz', display_name: 'Kunz Bea', role: 'viewer' },
    ])
    await renderMembers()

    expect(screen.getByText('kunz')).toBeTruthy()
    expect(Array.from(document.querySelectorAll('.adm-members-role')).map((e) => e.textContent))
      .toEqual([appConfig.copy.roles.editor, appConfig.copy.roles.viewer])
  })
})

// Die Status-Pille ist jetzt der gemeinsame StatusBadge statt handgezeichneter Spans. Die Spalte
// heisst «Status», also trägt die Pille kein eigenes Label mehr — Text und Ton müssen bleiben.
describe('der Status in der Tabelle', () => {
  it('sagt weiterhin Aktiv bzw. Inaktiv, mit dem passenden Ton', async () => {
    apiGet.mockResolvedValue([
      EXISTING,
      { ...EXISTING, id: 'u2', username: 'kunz', display_name: 'Kunz Bea', is_active: false },
    ])
    await renderMembers()

    expect(screen.getByText('kunz')).toBeTruthy()
    expect(Array.from(document.querySelectorAll('.adm-badge-state')).map((e) => e.textContent))
      .toEqual([C.active, C.inactive])
    expect(document.querySelectorAll('.adm-badge.on')).toHaveLength(1)
    expect(document.querySelectorAll('.adm-badge.off')).toHaveLength(1)
  })
})

describe('Mitglied bearbeiten — dort EXISTIERT der Wert', () => {
  it('preselects the member\'s current role and never returns to «nothing chosen»', async () => {
    apiGet.mockResolvedValue([EXISTING, { ...EXISTING, id: 'u2', username: 'kunz', display_name: 'Kunz Bea', role: 'viewer' }])
    await renderMembers()
    expect(screen.getByText('kunz')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: `Geschützte Aktionen für Kunz Bea` }))
    fireEvent.click(await screen.findByText(Cc.edit))

    const viewerCard = screen.getByRole('radio', { name: new RegExp(appConfig.copy.roles.viewer) })
    expect(viewerCard.getAttribute('aria-checked')).toBe('true')

    // switching to Bearbeiter and saving asks first — a new role signs the person out, through
    // this door as through the ⋯ menu's (sweep 09.11.2026) — and patches the role after «Ja»
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(appConfig.copy.roles.editor) }))
    apiPatch.mockResolvedValue({})
    fireEvent.click(screen.getByRole('button', { name: Cc.save }))
    expect(apiPatch).not.toHaveBeenCalled()
    expect(screen.getByRole('alertdialog').textContent)
      .toContain('Kunz Bea zu «Bearbeiter» machen? Die Person wird auf ihren Geräten abgemeldet.')
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.admin.common.confirmYes }))
    await waitFor(() => expect(apiPatch).toHaveBeenCalled())
    expect((apiPatch.mock.calls[0][1] as { role: string }).role).toBe('editor')
  })

  const editKunz = async () => {
    apiGet.mockResolvedValue([EXISTING, { ...EXISTING, id: 'u2', username: 'kunz', display_name: 'Kunz Bea', role: 'viewer' }])
    apiPatch.mockResolvedValue({})
    await renderMembers()
    fireEvent.click(screen.getByRole('button', { name: `Geschützte Aktionen für Kunz Bea` }))
    fireEvent.click(await screen.findByText(Cc.edit))
  }

  it('«Abbrechen» on the role question writes nothing and leaves the form as it was typed', async () => {
    await editKunz()
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(appConfig.copy.roles.el) }))
    fireEvent.click(screen.getByRole('button', { name: Cc.save }))
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.admin.common.confirmNo }))
    expect(apiPatch).not.toHaveBeenCalled()
    expect(screen.getByRole('radio', { name: new RegExp(appConfig.copy.roles.el) }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('button', { name: Cc.save })).toBeTruthy()
  })

  it('a save that keeps the role signs nobody out and is not asked about', async () => {
    await editKunz()
    fireEvent.change(document.querySelector<HTMLInputElement>('.adm-members-editbox .adm-input')!, { target: { value: 'Kunz Beatrice' } })
    fireEvent.click(screen.getByRole('button', { name: Cc.save }))
    await waitFor(() => expect(apiPatch).toHaveBeenCalled())
    expect(apiPatch.mock.calls[0][1]).toMatchObject({ display_name: 'Kunz Beatrice', role: 'viewer' })
  })
})

// Sweep 09.11.2026, UX.14: both sign the person out on their devices, and both fired on one tap
// from the ⋯ menu. They ask first now, with the Verwaltung's two-step confirm.
describe('«Deaktivieren» und der Rollenwechsel im ⋯-Menü', () => {
  const twoMembers = [EXISTING, { ...EXISTING, id: 'u2', username: 'kunz', display_name: 'Kunz Bea' }]
  const pick = async (label: string) => {
    apiGet.mockResolvedValue(twoMembers)
    apiPatch.mockResolvedValue({})
    await renderMembers()
    fireEvent.click(screen.getByRole('button', { name: 'Geschützte Aktionen für Kunz Bea' }))
    fireEvent.click(await screen.findByText(label))
  }

  it.each([
    ['Deaktivieren', C.deactivate, { is_active: false }],
    ['Rollenwechsel', C.toViewer, { role: 'viewer' }],
  ])('%s fragt zuerst und schreibt erst nach «Ja»', async (_name, label, patch) => {
    await pick(label)
    expect(apiPatch).not.toHaveBeenCalled()
    const ask = screen.getByRole('alertdialog')
    expect(ask.textContent).toContain('Kunz Bea')
    // on a line of its own under the member's row, not in the narrow Aktionen cell beside the name
    const askRow = ask.closest('tr')
    expect(askRow?.querySelector('td')?.colSpan).toBe(6)
    expect(askRow?.previousElementSibling?.textContent).toContain('kunz')
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.admin.common.confirmYes }))
    await waitFor(() => expect(apiPatch).toHaveBeenCalledWith('/api/auth/users/u2', patch))
  })

  it('«Abbrechen» schreibt nichts und bringt das Menü zurück', async () => {
    await pick(C.deactivate)
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.admin.common.confirmNo }))
    expect(apiPatch).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Geschützte Aktionen für Kunz Bea' }).disabled).toBe(false)
  })
})


describe('account list search', () => {
  it('finds display names and usernames without weakening the last-editor guard', async () => {
    apiGet.mockResolvedValue([
      EXISTING,
      { ...EXISTING, id: 'u2', username: 'meier', display_name: 'Meier Lea', role: 'viewer' },
    ])
    await renderMembers()
    const search = screen.getByRole('textbox', { name: C.search })
    fireEvent.change(search, { target: { value: 'fu' } })
    expect(screen.getByText(EXISTING.display_name)).toBeTruthy()
    expect(screen.queryByText('Meier Lea')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: C.guardLabel.replace('{name}', EXISTING.display_name) }))
    expect(screen.getByRole('menuitem', { name: /Deaktivieren/ }).getAttribute('aria-disabled')).toBe('true')
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.change(search, { target: { value: 'meier' } })
    expect(screen.getByText('Meier Lea')).toBeTruthy()
    expect(screen.queryByText(EXISTING.display_name)).toBeNull()
    fireEvent.change(search, { target: { value: 'zzzzzzzz' } })
    expect(screen.getByText(C.noMatches)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: appConfig.copy.clearSearch }))
    expect(screen.getByText(EXISTING.display_name)).toBeTruthy()
    expect(apiPost).not.toHaveBeenCalled()
    expect(apiPatch).not.toHaveBeenCalled()
  })
})
