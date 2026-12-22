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
vi.mock('./authMediaCache', () => ({ syncMediaCacheAuth: vi.fn() }))
vi.mock('./api/workspaceCacheOwner', () => ({ denyWorkspaceCache: vi.fn(), setWorkspaceCacheOwner: vi.fn() }))
const { forgetPushRegistration } = vi.hoisted(() => ({ forgetPushRegistration: vi.fn() }))
vi.mock('./push', () => ({ forgetPushRegistration }))

import * as deploymentConfig from './deploymentConfig'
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
    expect(apiPost).toHaveBeenCalledWith('/api/auth/logout', native ? { token: 'phone' } : undefined)
    expect(app.current.user).toBeNull()
  })

  it('a cleanup that hangs does not hold the logout back', async () => {
    forgetPushRegistration.mockReturnValue(new Promise(() => { /* never answers */ }))
    const app = await signedIn()

    await act(() => app.current.logout())

    expect(sent).toEqual(['POST /api/auth/logout'])
    expect(app.current.user).toBeNull()
  })
})
