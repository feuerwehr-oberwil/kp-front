import { describe, expect, it } from 'vitest'
import { buildManifest } from './ueben-manifest.mjs'
import { parseManifest } from '../src/lib/ueben/clips'

const clip = (id, chapter, extra = {}) => ({ id, chapter, title: id, src: `${id}.mp4`, dur: 60, steps: [{ t: 4 }, { t: 20 }], ...extra })

describe('buildManifest', () => {
  it('numbers chapters and clips in recording order, and the player reads the result', () => {
    const { manifest, files } = buildManifest([{ dir: '/r6', clips: [clip('tafel-a', 'Tafel'), clip('trupps-a', 'Trupps'), clip('tafel-b', 'Tafel')] }])
    expect(manifest.chapters.map((c) => [c.n, c.title, c.clips.map((k) => `${k.n}:${k.id}`)])).toEqual([
      [1, 'Tafel', ['1:tafel-a', '2:tafel-b']],
      [2, 'Trupps', ['1:trupps-a']],
    ])
    expect(manifest.chapters[0].clips[0]).toMatchObject({ video: 'tafel-a.mp4', poster: 'posters/tafel-a.jpg', steps: [4, 20] })
    expect(files[0]).toEqual({ id: 'tafel-a', from: '/r6/tafel-a.mp4', poster: 5 })
    expect(parseManifest(manifest).chapters[1].clips[0]).toMatchObject({ id: 'trupps-a', ch: 2, n: 1 })
  })

  it('lets a later run replace a clip – title, length, video – in its first place', () => {
    const { manifest, files } = buildManifest([
      { dir: '/r5', clips: [clip('tafel-a', 'Tafel'), clip('tafel-b', 'Tafel')] },
      { dir: '/r6', clips: [clip('tafel-a', 'Tafel', { title: 'Merged', dur: 90 })] },
    ])
    expect(manifest.chapters[0].clips.map((k) => [k.id, k.title, k.dur])).toEqual([['tafel-a', 'Merged', 90], ['tafel-b', 'tafel-b', 60]])
    expect(files.find((f) => f.id === 'tafel-a')?.from).toBe('/r6/tafel-a.mp4')
  })

  it('follows the order file first, keeps the rest in recording order, and reports ids nobody recorded', () => {
    const { manifest, warnings } = buildManifest(
      [{ dir: '/r', clips: [clip('trupps-a', 'Trupps'), clip('tafel-a', 'Tafel'), clip('tafel-b', 'Tafel'), clip('tafel-c', 'Tafel')] }],
      [{ chapter: 'Tafel', clips: ['tafel-c', 'tafel-gone'] }],
    )
    expect(manifest.chapters.map((c) => [c.title, c.clips.map((k) => k.id)])).toEqual([
      ['Tafel', ['tafel-c', 'tafel-a', 'tafel-b']],
      ['Trupps', ['trupps-a']],
    ])
    expect(warnings).toEqual(['order: «Tafel» lists tafel-gone, which no run recorded in that chapter'])
  })

  it('drops a chapter the order names but nobody recorded, so the numbers have no gap', () => {
    const { manifest } = buildManifest([{ dir: '/r', clips: [clip('trupps-a', 'Trupps')] }], [{ chapter: 'Tafel' }, { chapter: 'Trupps' }])
    expect(manifest.chapters.map((c) => [c.n, c.title])).toEqual([[1, 'Trupps']])
  })
})
