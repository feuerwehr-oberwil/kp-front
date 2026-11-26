// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useClipManifest } from './useClipManifest'

const manifest = (title: string) => ({
  chapters: [{ n: 1, title, clips: [{ id: `${title}-1`, n: 1, title: 'Eins', video: 'a.mp4', dur: 10, steps: [] }] }],
})

afterEach(() => { vi.unstubAllGlobals() })

describe('useClipManifest', () => {
  it('opens on the clip of the newest load and drops one it overtook', async () => {
    const replies = new Map<string, (r: Response) => void>()
    vi.stubGlobal('fetch', vi.fn((url: string) => new Promise<Response>((done) => { replies.set(url, done) })))
    const onStart = vi.fn()
    const { result, rerender } = renderHook(({ base }) => useClipManifest(base, undefined, onStart), { initialProps: { base: '/old' } })
    rerender({ base: '/new' })

    await act(async () => { replies.get('/new/catalogue.json')?.(Response.json(manifest('new'))) })
    await act(async () => { replies.get('/old/catalogue.json')?.(Response.json(manifest('old'))) })

    await waitFor(() => expect(result.current.load.state).toBe('ready'))
    expect(onStart).toHaveBeenCalledTimes(1)
    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ id: 'new-1' }))
  })

  it('fails, then loads again on retry', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 })).mockResolvedValueOnce(Response.json(manifest('t')))
    vi.stubGlobal('fetch', fetch)
    const { result } = renderHook(() => useClipManifest('/c', undefined, () => {}))
    await waitFor(() => expect(result.current.load.state).toBe('failed'))
    act(() => result.current.retry())
    expect(result.current.load.state).toBe('loading')
    await waitFor(() => expect(result.current.load.state).toBe('ready'))
  })
})
