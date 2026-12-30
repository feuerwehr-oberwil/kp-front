// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// «Abmelden» drops this browser's push registration (lib/push · forgetPushRegistration) beside
// the logout POST: the POST still leaves at once, as it always did, whatever the cleanup does.
const { apiGet, apiPost } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn() }))
vi.mock('./api', async () => {
  const actual = await vi.importActual<typeof import('./api')>('./api')
  return { ...actual, apiGet, apiPost }
})
vi.mock('./idb', () => ({ idbGet: vi.fn().mockResolvedValue(null), idbSet: vi.fn(), idbDel: vi.fn() }))
const { sweepSignedOut } = vi.hoisted(() => ({ sweepSignedOut: vi.fn(async () => undefined) }))
vi.mock('./signOutSweep', () => ({ sweepSignedOut }))
vi.mock('./authMediaCache', () => ({ syncMediaCacheAuth: vi.fn() }))
vi.mock('./api/workspaceCacheOwner', () => ({ denyWorkspaceCache: vi.fn(), setWorkspaceCacheOwner: vi.fn() }))
const { forgetPushRegistration } = vi.hoisted(() => ({ forgetPushRegistration: vi.fn() }))
vi.mock('./push', () => ({ forgetPushRegistration }))
const { noteSignedIn } = vi.hoisted(() => ({ noteSignedIn: vi.fn(async () => undefined) }))
vi.mock('../native/station', () => ({ noteSignedIn }))

import * as deploymentConfig from './deploymentConfig'
import { ApiError } from './api'
import { AuthProvider, useAuth } from './auth'

const EDITOR_USER = { id: 'ed-1', username: 'fu', display_name: 'FU', role: 'editor', color: null, last_login: null }
const wrapper = ({ children }: { children: ReactNode }) => <AuthProvider>{children}</AuthProvider>
/** every request in order */
const sent: string[] = []

async function signedIn() {
  const { result } = renderHook(() => useAuth(), { wrapper })
  await waitFor(() => expect(result.current.user).toEqual(EDITOR_USER))
  sent.length = 0
  return result
}

beforeEach(() => {
  localStorage.clear()
  sent.length = 0
  apiGet.mockReset().mockResolvedValue(EDITOR_USER)
  apiPost.mockReset().mockImplementation(async (path: string) => { sent.push(`POST ${path}`); return { ok: true } })
  forgetPushRegistration.mockReset()
  vi.spyOn(deploymentConfig, 'isDemoMode').mockReturnValue(false)
  vi.spyOn(deploymentConfig, 'ensureSessionConfig').mockResolvedValue()
  vi.spyOn(deploymentConfig, 'hasStationConfig').mockReturnValue(true)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('AuthProvider — «Abmelden» and this browser’s push registration', () => {
  it.each([false, true])('sends the native token only for native logout (%s)', async native => {
    vi.stubGlobal('Capacitor', { isNativePlatform: () => native })
    forgetPushRegistration.mockImplementation(async () => { sent.push('push cleanup'); return 'phone' })
    const app = await signedIn()

    await act(() => app.current.logout())

    expect(sent).toEqual(['push cleanup', 'POST /api/auth/logout'])
    expect(apiPost).toHaveBeenCalledWith('/api/auth/logout', native ? { token: 'phone' } : undefined, expect.anything())
    expect(app.current.user).toBeNull()
  })

  it('tells the phone app who is signed in only once it is sure, and after a sign-out without a network that nobody is', async () => {
    vi.stubGlobal('Capacitor', { isNativePlatform: () => true })
    noteSignedIn.mockClear()
    let answer = (_user: typeof EDITOR_USER) => {}
    apiGet.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    const { result } = renderHook(() => useAuth(), { wrapper })
    await act(async () => undefined)
    expect(noteSignedIn).not.toHaveBeenCalled()
    await act(async () => answer(EDITOR_USER))
    await waitFor(() => expect(noteSignedIn.mock.calls).toEqual([[true]]))
    apiPost.mockRejectedValue(new TypeError('no network'))
    await act(() => result.current.logout())
    await waitFor(() => expect(noteSignedIn.mock.calls).toEqual([[true], [false]]))
  })

  it('tells the phone app nothing when the server could not be asked who is signed in', async () => {
    vi.stubGlobal('Capacitor', { isNativePlatform: () => true })
    noteSignedIn.mockClear()
    apiGet.mockRejectedValue(new ApiError(0, 'no network'))
    const { result } = renderHook(() => useAuth(), { wrapper })
    await waitFor(() => expect(result.current).toMatchObject({ loading: false, probeUnreachable: true }))
    await act(async () => undefined)
    expect(noteSignedIn).not.toHaveBeenCalled()
    // the person signs in and out again: now it is sure, although the first question stays open
    apiPost.mockResolvedValue(EDITOR_USER)
    vi.spyOn(deploymentConfig, 'loadDeploymentConfig').mockResolvedValue({})
    await act(() => result.current.login('ed-1', '123456'))
    await act(() => result.current.logout())
    await waitFor(() => expect(noteSignedIn.mock.calls).toEqual([[true], [false]]))
  })

  it('a cleanup that hangs does not hold the logout back', async () => {
    forgetPushRegistration.mockReturnValue(new Promise(() => { /* never answers */ }))
    const app = await signedIn()

    await act(() => app.current.logout())

    expect(sent).toEqual(['POST /api/auth/logout'])
    expect(app.current.user).toBeNull()
  })
})

// without network the session stays on the server: the sign-out is owed (lib/signOutOwed), and the
// login screen says so (LoginScreen · signOutOpen)
describe('AuthProvider — an «Abmelden» the server never got', () => {
  const answer = (status: number) => apiPost.mockImplementation(async (path: string) => {
    if (path === '/api/auth/logout') throw new ApiError(status, 'x')
    return EDITOR_USER
  })

  it('locks the device, stays open until the next login', async () => {
    const app = await signedIn()
    answer(0)

    await act(() => app.current.logout())
    expect(app.current.user).toBeNull()
    expect(app.current.signOutOpen).toBe(true)

    apiPost.mockClear()
    await act(() => app.current.login('ed-1', '123456'))
    expect(app.current.signOutOpen).toBe(false)
    // the sign-out never got through, so the Verwaltung of the last person is ended by itself
    expect(apiPost.mock.calls.map(([path]) => path)).toEqual(['/api/auth/logout', '/api/auth/login', '/api/admin/logout'])
  })

  it('is open too when something on the way refused it: the session was not ended', async () => {
    const app = await signedIn()
    answer(403)
    await act(() => app.current.logout())
    expect(app.current.signOutOpen).toBe(true)
  })

  it('is not open once the server ended the session, or says there is none', async () => {
    const app = await signedIn()
    await act(() => app.current.logout())
    expect(app.current.signOutOpen).toBe(false)

    answer(401)
    await act(() => app.current.logout())
    expect(app.current.signOutOpen).toBe(false)
  })

  it('a new start opens nothing as the last person: it sends the sign-out first, until it is through', async () => {
    const first = await signedIn()
    answer(0)
    await act(() => first.current.logout())
    cleanup() // the page goes; the cookies would still answer as the editor
    apiGet.mockClear()

    const { result } = renderHook(() => useAuth(), { wrapper })
    await waitFor(() => expect(result.current).toMatchObject({ loading: false, user: null, signOutOpen: true }))
    expect(apiGet).not.toHaveBeenCalled()

    apiPost.mockResolvedValue({ ok: true }) // the network is back
    await act(async () => { window.dispatchEvent(new Event('online')) })
    await waitFor(() => expect(result.current.signOutOpen).toBe(false))
    expect(result.current.user).toBeNull()
    expect(localStorage.length).toBe(0)
  })

  it('a sign-out that waited behind a sign-in is not sent: it would end the new session', async () => {
    const app = await signedIn()
    answer(0)
    await act(() => app.current.logout())
    apiPost.mockClear().mockImplementation(async (path: string) => { sent.push(path); return EDITOR_USER })
    sent.length = 0
    await act(() => app.current.login('ed-1', '123456'))
    // the last person's session goes first, with their Verwaltung
    expect(sent).toEqual(['/api/auth/logout', '/api/auth/login'])
    apiPost.mockClear()
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(apiPost).not.toHaveBeenCalled()
    expect(app.current.user).toEqual(EDITOR_USER)
  })
})
