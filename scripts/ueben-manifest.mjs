#!/usr/bin/env node
// «Üben»: turns the recorder's clips.json files into the ONE folder the clip player reads
// (lib/ueben/clips · appConfig.ueben.clipsUrl) – upload that folder as it is (the R2 bucket), or
// serve it in dev (`UEBEN_CLIPS_DIR=<out> pnpm dev`, vite.config · uebenClipsDev).
//
//   node scripts/ueben-manifest.mjs --out <dir> [--order order.json] [--no-posters] <clips.json>…
//
// Each recording run writes a clips.json: [{ id, chapter, title, src, dur, steps: [{ t, text }] }],
// `src` relative to that file. Later files win per clip id – a re-recording replaces its clip,
// title and all. Out come <dir>/clips.json (chapters numbered, clips numbered per chapter, the
// step start times), <dir>/<id>.mp4 (hard-linked, copied across file systems) and
// <dir>/posters/<id>.jpg (one still per clip, just after the first caption, by `ffmpeg` on the
// PATH or the one $FFMPEG names).
//
// order.json fixes the order: [{ "chapter": "Die Startseite", "clips": ["startseite-ueberblick", …] }, …].
// Listed chapters come first in that order, then the others as they first appear; in a chapter
// the listed clips come first, then the others as they appear. A listed id no run recorded is
// reported and skipped.

import { copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

/**
 * The manifest and the files behind it, from parsed clips.json inputs (pure – no disk).
 * @param {{ dir: string, clips: { id: string, chapter: string, title: string, src: string, dur: number, steps: { t: number }[] }[] }[]} inputs
 * @param {{ chapter: string, clips?: string[] }[]} [order]
 * @returns {{ manifest: { chapters: { n: number, title: string, clips: object[] }[] }, files: { id: string, from: string, poster: number }[], warnings: string[] }}
 */
export function buildManifest(inputs, order = []) {
  /** @type {Map<string, { clip: object, dir: string }>} the latest recording per id, in first-seen order */
  const byId = new Map()
  for (const { dir, clips } of inputs) {
    for (const clip of clips) byId.set(clip.id, { clip, dir })
  }
  const warnings = []
  const chapterOrder = order.map((o) => o.chapter)
  for (const { clip } of byId.values()) if (!chapterOrder.includes(clip.chapter)) chapterOrder.push(clip.chapter)

  const chapters = []
  const files = []
  for (const title of chapterOrder) {
    const listed = order.find((o) => o.chapter === title)?.clips ?? []
    for (const id of listed) {
      if (byId.get(id)?.clip.chapter !== title) warnings.push(`order: «${title}» lists ${id}, which no run recorded in that chapter`)
    }
    const inChapter = [...byId.values()].filter(({ clip }) => clip.chapter === title)
    const rank = (id) => (listed.includes(id) ? listed.indexOf(id) : listed.length)
    // a stable sort: unlisted clips keep the order they were recorded in
    const sorted = inChapter.map((e, i) => ({ e, i })).sort((a, b) => rank(a.e.clip.id) - rank(b.e.clip.id) || a.i - b.i).map(({ e }) => e)
    if (!sorted.length) continue
    const n = chapters.length + 1
    chapters.push({
      n,
      title,
      clips: sorted.map(({ clip, dir }, i) => {
        const steps = clip.steps.map((s) => s.t)
        files.push({ id: clip.id, from: resolve(dir, clip.src), poster: Math.min(clip.dur / 2, (steps[0] ?? 0) + 1) })
        return { id: clip.id, n: i + 1, title: clip.title, src: `${clip.id}.mp4`, poster: `posters/${clip.id}.jpg`, dur: clip.dur, steps }
      }),
    })
  }
  return { manifest: { chapters }, files, warnings }
}

function main(argv) {
  const out = argv[argv.indexOf('--out') + 1]
  const orderPath = argv.includes('--order') ? argv[argv.indexOf('--order') + 1] : undefined
  const posters = !argv.includes('--no-posters')
  const inputs = argv.filter((a, i) => a.endsWith('.json') && a !== orderPath && argv[i - 1] !== '--out')
  if (!argv.includes('--out') || !out || !inputs.length) {
    console.error('usage: node scripts/ueben-manifest.mjs --out <dir> [--order order.json] [--no-posters] <clips.json>…')
    process.exit(2)
  }
  const read = (p) => JSON.parse(readFileSync(p, 'utf8'))
  const { manifest, files, warnings } = buildManifest(
    inputs.map((p) => ({ dir: dirname(resolve(p)), clips: read(p) })),
    orderPath ? read(orderPath) : [],
  )
  for (const w of warnings) console.warn(`! ${w}`)
  mkdirSync(join(out, 'posters'), { recursive: true })
  for (const f of files) {
    if (!existsSync(f.from)) throw new Error(`${f.id}: no video at ${f.from}`)
    const to = join(out, `${f.id}.mp4`)
    rmSync(to, { force: true })
    try { linkSync(f.from, to) } catch { copyFileSync(f.from, to) }
    if (posters) {
      execFileSync(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-y', '-ss', String(f.poster), '-i', f.from, '-frames:v', '1', '-vf', 'scale=800:-2', '-q:v', '4', join(out, 'posters', `${f.id}.jpg`)])
    }
  }
  writeFileSync(join(out, 'clips.json'), `${JSON.stringify(manifest, null, 1)}\n`)
  const clips = manifest.chapters.reduce((a, c) => a + c.clips.length, 0)
  console.log(`${out}/clips.json: ${manifest.chapters.length} chapters, ${clips} clips`)
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2))
