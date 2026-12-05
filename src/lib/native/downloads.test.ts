// @vitest-environment jsdom
// Exercise the bridge contract with real Blob encoding and a mock native cache and chooser.
import { beforeEach, expect, it, vi } from 'vitest'
import { Capacitor } from '@capacitor/core'
import { Filesystem } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'
import { shareBlob } from './downloads'

vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: vi.fn(() => 'android') } }))
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Cache: 'CACHE' },
  Filesystem: { writeFile: vi.fn(), appendFile: vi.fn() },
}))
vi.mock('@capacitor/share', () => ({ Share: { share: vi.fn() } }))

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(Filesystem.writeFile).mockResolvedValue({ uri: 'file:///cache/rapport.pdf' })
})

it('shares the cached file after the last byte is written', async () => {
  vi.mocked(Share.share).mockResolvedValueOnce({ activityType: 'files' })
  const bytes = new Uint8Array(512 * 1024 + 1)
  bytes[bytes.length - 1] = 255
  expect(await shareBlob(new Blob([bytes]), '../rapport.pdf')).toBe('saved')
  const file = vi.mocked(Filesystem.writeFile).mock.calls[0][0]
  expect(file.directory).toBe('CACHE')
  expect(file.path).toMatch(/^downloads\/[^/]+\/_rapport\.pdf$/)
  expect(Filesystem.appendFile).toHaveBeenCalledWith({ directory: 'CACHE', path: file.path, data: '/w==' })
  expect(Share.share).toHaveBeenCalledWith({ files: ['file:///cache/rapport.pdf'] })
})

it('reports chooser dismissal and cache write errors', async () => {
  vi.mocked(Share.share).mockRejectedValueOnce(new Error('Share canceled'))
  expect(await shareBlob(new Blob(), 'a')).toBe('cancelled')
  vi.mocked(Share.share).mockResolvedValueOnce({ activityType: '' })
  expect(await shareBlob(new Blob(), 'a')).toBe('cancelled')
  vi.mocked(Filesystem.writeFile).mockRejectedValueOnce(new Error('Disk full'))
  expect(await shareBlob(new Blob(), 'a')).toBe('failed')
  expect(Share.share).toHaveBeenCalledTimes(2)
})

it('accepts iOS completion even when the activity has no identifier', async () => {
  vi.mocked(Capacitor.getPlatform).mockReturnValueOnce('ios')
  vi.mocked(Share.share).mockResolvedValueOnce({ activityType: '' })
  expect(await shareBlob(new Blob(), 'a')).toBe('saved')
})

it('captures a click from inside a download link before a row stops propagation', async () => {
  await import('./downloadLinks')
  vi.mocked(Share.share).mockResolvedValueOnce({ activityType: 'files' })
  const fetch = vi.fn().mockResolvedValue({ ok: true, headers: new Headers(), blob: async () => new Blob(['data']) })
  vi.stubGlobal('fetch', fetch)
  const link = document.createElement('a')
  link.download = 'journal.txt'
  link.href = '/file'
  link.addEventListener('click', (event) => event.stopPropagation())
  const label = link.appendChild(document.createElement('span'))
  document.body.appendChild(link)
  try {
    expect(label.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(false)
    await vi.waitFor(() => expect(Share.share).toHaveBeenCalledOnce())
    expect(fetch).toHaveBeenCalledWith(link.href)
    expect(vi.mocked(Filesystem.writeFile).mock.calls[0][0].path).toMatch(/\/journal\.txt$/)
  } finally {
    link.remove()
    vi.unstubAllGlobals()
  }
})
