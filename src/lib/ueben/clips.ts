// «Üben» clips: the catalogue the player reads (<base>/catalogue.json, format 1 – docs/ueben-clips.md)
// and the pure helpers over it.
//
// scripts/ueben-publish.mjs writes the catalogue next to the videos, one folder per app on the
// shared Cloudflare Pages project (kp-ueben.pages.dev/<app>/). `appConfig.ueben.clipsUrl` names
// that folder; empty = no clips, and «Üben» opens the practice Einsatz directly, as before the player.
//
// Pure module: no React, no DOM, so the site build (src/ueben-site) can bundle it too.

/** One narrated clip. `steps` are the caption start times in seconds, in order. */
export interface Clip {
  id: string
  /** chapter number (1-based) and the clip's number in it – «3.2» */
  ch: number
  n: number
  title: string
  /** video path relative to the catalogue's folder */
  video: string
  /** German WebVTT subtitles (the step sentences), relative too */
  vtt?: string
  /** poster still, relative too; absent = the video's first frame */
  poster?: string
  dur: number
  steps: number[]
}

/** A heading inside a long chapter (owner pick 28.11.2026: «Die Startseite» keeps its name and
 *  numbers – the narration refers to them – and gets headed groups instead of a split). */
export interface Section {
  title: string
  /** the `n` of the clip it starts at */
  from: number
}

export interface Chapter {
  n: number
  title: string
  /** absent = no headings */
  sections?: Section[]
  clips: Clip[]
}

export interface ClipManifest {
  chapters: Chapter[]
}

/** A field of the manifest is not what the player needs – the file is ours, so this is a bug. */
export class ManifestError extends Error {}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown, at: string): string => {
  if (typeof v !== 'string' || v === '') throw new ManifestError(`${at}: expected a string`)
  return v
}
const num = (v: unknown, at: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new ManifestError(`${at}: expected a number`)
  return v
}

/** Checks a fetched catalogue.json and returns it typed; throws ManifestError on the first bad field. */
export function parseManifest(raw: unknown): ClipManifest {
  if (!isRecord(raw) || !Array.isArray(raw.chapters)) throw new ManifestError('chapters: expected a list')
  const chapters = raw.chapters.map((c: unknown, ci): Chapter => {
    const at = `chapters[${ci}]`
    if (!isRecord(c) || !Array.isArray(c.clips)) throw new ManifestError(`${at}.clips: expected a list`)
    const n = num(c.n, `${at}.n`)
    if (c.sections !== undefined && !Array.isArray(c.sections)) throw new ManifestError(`${at}.sections: expected a list`)
    return {
      n,
      title: str(c.title, `${at}.title`),
      sections: c.sections?.map((x: unknown, si): Section => {
        const sat = `${at}.sections[${si}]`
        if (!isRecord(x)) throw new ManifestError(`${sat}: expected an object`)
        return { title: str(x.title, `${sat}.title`), from: num(x.from, `${sat}.from`) }
      }),
      clips: c.clips.map((k: unknown, ki): Clip => {
        const kat = `${at}.clips[${ki}]`
        if (!isRecord(k) || !Array.isArray(k.steps)) throw new ManifestError(`${kat}.steps: expected a list`)
        return {
          id: str(k.id, `${kat}.id`),
          ch: n,
          n: num(k.n, `${kat}.n`),
          title: str(k.title, `${kat}.title`),
          video: str(k.video, `${kat}.video`),
          vtt: k.vtt === undefined ? undefined : str(k.vtt, `${kat}.vtt`),
          poster: k.poster === undefined ? undefined : str(k.poster, `${kat}.poster`),
          dur: num(k.dur, `${kat}.dur`),
          steps: k.steps.map((t: unknown, ti) => num(t, `${kat}.steps[${ti}]`)),
        }
      }),
    }
  })
  return { chapters }
}

/** Fetches and checks `<base>/catalogue.json`. */
export async function loadManifest(base: string, fetchImpl: typeof fetch = fetch): Promise<ClipManifest> {
  const res = await fetchImpl(`${base}/catalogue.json`, { cache: 'no-cache' })
  if (!res.ok) throw new Error(`catalogue.json: HTTP ${res.status}`)
  return parseManifest(await res.json())
}

/** A path from the manifest as a URL under its folder. */
export const clipUrl = (base: string, path: string) => `${base}/${path}`

/** Every clip in watching order. */
export const allClips = (m: ClipManifest): Clip[] => m.chapters.flatMap((c) => c.clips)

/** The clip a player opens on: `wanted` when the manifest has it; else, for a wanted id that a
 *  re-recording merged away, the first clip of its chapter (ids are «<chapter key>-<clip>», e.g.
 *  «tafel-seiten»); else the first not yet seen, else the first of all. `undefined` only for an
 *  empty manifest. */
export function startClip(m: ClipManifest, seen: ReadonlySet<string>, wanted?: string): Clip | undefined {
  const all = allClips(m)
  const key = wanted?.split('-')[0]
  return all.find((c) => c.id === wanted)
    ?? (key ? all.find((c) => c.id.startsWith(`${key}-`)) : undefined)
    ?? all.find((c) => !seen.has(c.id)) ?? all[0]
}

/** The clips before and after `id` in watching order, across chapter ends. */
export function neighbours(m: ClipManifest, id: string): { prev?: Clip; next?: Clip } {
  const all = allClips(m)
  const i = all.findIndex((c) => c.id === id)
  return i < 0 ? {} : { prev: all[i - 1], next: all[i + 1] }
}

/** The step bar's segments: the intro card before the first caption is a segment of its own, then
 *  step i runs from its caption to the next one – so the first caption gets its mark too (reviewer
 *  28.11.2026: Rück 9.5 / 10.2 «Kapitelmarke fehlt»). A first caption within 1 s of the start opens
 *  the bar itself (no sliver of an intro). A clip without steps is one segment. */
export function segments(clip: Pick<Clip, 'steps' | 'dur'>): { start: number; end: number }[] {
  const starts = [0, ...clip.steps.filter((t) => t > 1)]
  return starts.map((start, i) => ({ start, end: starts[i + 1] ?? clip.dur }))
}

/** «1:13» – a duration or a position in a clip. */
export function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** «3.2» */
export const clipNo = (c: Pick<Clip, 'ch' | 'n'>) => `${c.ch}.${c.n}`
