// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setWorkspaceCacheOwner } from './api/workspaceCacheOwner'
import { useCrewPhotos } from './crewPhotos'

const answer = (photos: Record<string, string>, etag: string) => new Response(JSON.stringify({ photos }), { status: 200, headers: { ETag: etag } })
const server = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>()
/** a `/photos` answer that waits until `arrive` */
const slow = () => {
  let arrive = (_: Response) => {}
  server.mockReturnValueOnce(new Promise((done) => { arrive = done }))
  return (r: Response) => act(async () => { arrive(r); await new Promise((done) => setTimeout(done, 20)) })
}

beforeEach(() => {
  vi.stubGlobal('fetch', server)
  server.mockReset()
  setWorkspaceCacheOwner('me')
})
afterEach(() => { cleanup(); setWorkspaceCacheOwner(null); vi.unstubAllGlobals() })

describe('the crew photos', () => {
  it('stay while the Anwesenheit is shut, and a removed one goes with the next answer', async () => {
    server.mockResolvedValueOnce(answer({ a: 'QQ==' }, '"1"'))
    const first = renderHook(() => useCrewPhotos())
    await waitFor(() => expect(first.result.current).toEqual({ a: 'QQ==' }))
    first.unmount()
    const arrive = slow()
    const again = renderHook(() => useCrewPhotos())
    expect(again.result.current).toEqual({ a: 'QQ==' })
    expect(new Headers(server.mock.calls[1][1]?.headers).get('If-None-Match')).toBe('"1"')
    await arrive(answer({}, '"2"'))
    expect(again.result.current).toEqual({})
  })

  it('go at a sign-out, and an answer still on its way is not the next person’s', async () => {
    server.mockResolvedValueOnce(answer({ a: 'QQ==' }, '"1"'))
    const mine = renderHook(() => useCrewPhotos())
    await waitFor(() => expect(mine.result.current).toEqual({ a: 'QQ==' }))
    mine.unmount()
    const arriveLate = slow()
    const late = renderHook(() => useCrewPhotos())
    act(() => setWorkspaceCacheOwner(null))
    expect(late.result.current).toEqual({})
    late.unmount()
    act(() => setWorkspaceCacheOwner('next'))
    const arriveNext = slow()
    const next = renderHook(() => useCrewPhotos())
    await arriveLate(answer({ a: 'QQ==' }, '"1"'))
    expect(next.result.current).toEqual({})
    await arriveNext(answer({ b: 'Qg==' }, '"2"'))
    expect(next.result.current).toEqual({ b: 'Qg==' })
  })

  it('go when the server refuses the session, and stay when it is silent', async () => {
    server.mockResolvedValueOnce(answer({ a: 'QQ==' }, '"1"'))
    const { result } = renderHook(() => useCrewPhotos())
    await waitFor(() => expect(result.current).toEqual({ a: 'QQ==' }))
    server.mockRejectedValueOnce(new TypeError('offline'))
    await act(async () => { window.dispatchEvent(new Event('online')); await new Promise((done) => setTimeout(done, 20)) })
    expect(result.current).toEqual({ a: 'QQ==' })
    server.mockResolvedValue(new Response('{"detail":"nein"}', { status: 403 }))
    act(() => { window.dispatchEvent(new Event('online')) })
    await waitFor(() => expect(result.current).toEqual({}))
  })

  it.each(['/l/eyJhbGciOiJIUzI1NiJ9.abc.def', '/l/v0123456789abcdef'])('are not asked for on the link page %s of a signed-in phone', async (path) => {
    window.history.replaceState(null, '', path)
    const { result } = renderHook(() => useCrewPhotos())
    await new Promise((done) => setTimeout(done, 20))
    window.history.replaceState(null, '', '/')
    expect(result.current).toEqual({})
    expect(server).not.toHaveBeenCalled()
  })
})
