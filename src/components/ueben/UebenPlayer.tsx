// «Üben»: the clip player – «Die App in Clips» (owner pick A «Liste daneben», 25.11.2026). ONE
// player in two hosts: the app mounts it full-screen over everything (UebenPlayerOverlay, a lazy
// chunk, opened by the menus' «Üben» and the help's «Clip ansehen»), the website mounts it as its
// page (src/ueben-site → site/ueben/). It imports nothing the site build cannot bundle: no
// overlays, no copy catalogue beyond `appConfig.copy.ueben` (the site aliases appConfig).
//
// Left a list of the chapters, the open one with its clips (✓ = seen on this device, lib/ueben/seen);
// right the clip: where it stands, its title, the video, OUR bar under it (no native controls), and
// the way on. The step sentences come as the clip's German WebVTT subtitles, drawn by us (useCueLine), off at the start
// (Manuel's review, 26.11.2026); «UT» in the bar shows them. On a phone the list folds into «Alle Clips».

import { Fragment, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { appConfig } from '../../config/appConfig'
import { Icon } from '../../lib/icons'
import { cx } from '../../lib/cx'
import { fillTemplate } from '../../lib/template'
import { useIsPhone, useMediaQuery } from '../../lib/useIsPhone'
import { allClips, clipNo, clipUrl, clock, neighbours, segments, type Clip, type ClipManifest } from '../../lib/ueben/clips'
import { markSeen, reachedSeen, readSeen } from '../../lib/ueben/seen'
import { useClipManifest } from '../../lib/ueben/useClipManifest'
import { cueParts, useCueLine } from '../../lib/ueben/useCueLine'
import { useMediaPlayback } from '../../lib/useMediaPlayback'
import { Button, IconButton } from '../Button'
import { EmptyState } from '../EmptyState'
import { ListCard, ListRow } from '../ListRow'
import s from './UebenPlayer.module.css'

/** «Selbst ausprobieren»: the app opens its practice Einsatz, the site links to the demo's. */
export type UebenTry = { onClick: () => void } | { href: string }

const SPEEDS = [1, 1.25, 1.5, 2, 3] as const
type Speed = (typeof SPEEDS)[number]

export function UebenPlayer({ base, start, tryIt, onClose, brand }: {
  /** the clips' folder (appConfig.ueben.clipsUrl) */
  base: string
  /** the clip to open on (a help link); absent = where this device left off */
  start?: string
  /** absent where there is no practice Einsatz to go to (a link session) */
  tryIt?: UebenTry
  /** the ✕ in the head; absent on the site, which is a page */
  onClose?: () => void
  /** before the head's title – the site's way home */
  brand?: ReactNode
}) {
  const C = appConfig.copy.ueben.player
  // one column on a phone, and on a tablet held upright – beside the list its video was half wide
  const narrow = useMediaQuery('(max-width: 900px)')
  const phone = useIsPhone() || narrow
  const [seen, setSeen] = useState(readSeen)
  const [clipId, setClipId] = useState<string>()
  // the chapter the list has open: the clip's own, until another chapter's row is tapped
  const [openCh, setOpenCh] = useState<number>()
  const [listOpen, setListOpen] = useState(false)
  // the bar's speed and sound outlive a clip; the first clip waits for a tap, every picked one plays
  const [rate, setRate] = useState<Speed>(1)
  const [muted, setMuted] = useState(false)
  const [subs, setSubs] = useState(false)
  // the videos' shape (width / height): KP Front records a 1180×820 tablet, KP Rück 16:9; known
  // from the first clip's metadata on, so a later clip's frame does not jump
  const [aspect, setAspect] = useState(1180 / 820)
  const [autoPlay, setAutoPlay] = useState(false)
  const { load, retry } = useClipManifest(base, start, (first) => { setClipId(first?.id); setOpenCh(first?.ch) })

  const tryButton = (variant: 'secondary' | 'primary') => !tryIt ? null : 'href' in tryIt
    ? <a className={cx('ip-btn', variant === 'primary' && 'primary')} href={tryIt.href}>{C.tryIt}<Icon id="chevron" /></a>
    : <Button variant={variant} onClick={tryIt.onClick}>{C.tryIt}<Icon id="chevron" /></Button>

  const head = (
    <div className={s.head}>
      {brand}
      <h2 className={s.headTitle}>{appConfig.copy.ueben.menu}</h2>
      <span className={s.grow} />
      {tryButton('secondary')}
      {onClose && <button type="button" className="ip-x" onClick={onClose} aria-label={C.close}><Icon id="close" /></button>}
    </div>
  )

  if (load.state !== 'ready') {
    return (
      <div className={s.player}>
        {head}
        <div className={s.waiting}>
          {load.state === 'loading'
            ? <p className="ip-hint">{C.loading}</p>
            : <EmptyState icon="warn" title={C.failed}
                action={<Button onClick={retry}>{C.retry}</Button>} />}
        </div>
      </div>
    )
  }

  const { manifest } = load
  const all = allClips(manifest)
  const clip = all.find((c) => c.id === clipId) ?? all[0]
  const chapter = manifest.chapters.find((c) => c.n === clip?.ch)
  const pick = (c: Clip) => { setClipId(c.id); setOpenCh(c.ch); setListOpen(false); setAutoPlay(true) }
  const seenCount = all.filter((c) => seen.has(c.id)).length

  const list = (
    <ListCard look="rail" className={s.list}>
      {manifest.chapters.map((ch) => {
        const k = ch.clips.filter((c) => seen.has(c.id)).length
        const done = k === ch.clips.length
        const open = ch.n === openCh
        return (
          <Fragment key={ch.n}>
            <ListRow
              lead={<span className={cx(s.chNo, done && s.chDone, ch.n === clip?.ch && s.chNow)}>{done ? <Icon id="check" /> : ch.n}</span>}
              title={ch.title} end={`${k}/${ch.clips.length}`} chevron={false}
              aria-expanded={open} onClick={() => setOpenCh(open ? undefined : ch.n)}
            />
            {open && ch.clips.map((c) => (
              <ListRow key={c.id} className={s.clipRow} on={c.id === clip?.id} chevron={false}
                lead={<span className={s.clipNo}>{clipNo(c)}</span>} title={c.title}
                end={seen.has(c.id) ? <span className={s.tick} aria-label={C.seen}><Icon id="check" /></span> : clock(c.dur)}
                onClick={() => pick(c)}
              />
            ))}
          </Fragment>
        )
      })}
    </ListCard>
  )

  const summary = (
    <div className={s.sum}>
      <h3 className={s.sumTitle}>{C.title}</h3>
      <div className={s.meter}><i style={{ width: `${(100 * seenCount) / Math.max(1, all.length)}%` }} /></div>
      <p className="ip-hint">{fillTemplate(C.progress, { seen: seenCount, total: all.length, min: Math.round(all.reduce((a, c) => a + c.dur, 0) / 60) })}</p>
    </div>
  )

  return (
    <div className={cx(s.player, phone && s.phone)}>
      {head}
      <div className={s.body}>
        {!phone && <aside className={s.aside}>{summary}{list}</aside>}
        {clip && chapter && (
          <main className={s.main}>
            <p className={s.where}>{fillTemplate(C.where, { ch: chapter.n, chapters: manifest.chapters.length, chapter: chapter.title, n: clip.n, clips: chapter.clips.length })}</p>
            <h1 className={s.title}><span className={s.titleNo}>{clipNo(clip)}</span>{clip.title}</h1>
            {phone && (
              <div className={s.picker}>
                <Button block onClick={() => setListOpen((o) => !o)} aria-expanded={listOpen}>
                  {C.allClips}<span className={s.pickerCount}>{seenCount}/{all.length}</span><Icon id={listOpen ? 'chevron-up' : 'chevron-down'} />
                </Button>
                {listOpen && <div className={s.pickerList}>{summary}{list}</div>}
              </div>
            )}
            <ClipVideo key={clip.id} base={base} clip={clip} autoPlay={autoPlay}
              rate={rate} onRate={setRate} muted={muted} onMuted={setMuted} subs={subs} onSubs={setSubs} aspect={aspect} onAspect={setAspect}
              onSeen={() => setSeen((cur) => markSeen(cur, clip.id))} />
            <ClipNav manifest={manifest} clip={clip} onPick={pick} tryButton={tryButton('primary')} />
          </main>
        )}
      </div>
    </div>
  )
}

/** «‹ 3.1 …» and «Weiter: 3.3 … ›»; after the last clip the way on is «Selbst ausprobieren». */
function ClipNav({ manifest, clip, onPick, tryButton }: { manifest: ClipManifest; clip: Clip; onPick: (c: Clip) => void; tryButton: ReactNode }) {
  const C = appConfig.copy.ueben.player
  const { prev, next } = neighbours(manifest, clip.id)
  const label = (c: Clip) => `${clipNo(c)} ${c.title}`
  return (
    <div className={s.nav}>
      {prev
        ? <Button className={s.navPrev} icon={<Icon id="chevron-left" />} aria-label={fillTemplate(C.prev, { clip: label(prev) })} onClick={() => onPick(prev)}>
            <span className={s.navText}>{label(prev)}</span>
          </Button>
        : <span />}
      {next
        ? <Button variant="primary" className={s.navNext} onClick={() => onPick(next)}>
            <span className={s.navText}>{fillTemplate(C.next, { clip: label(next) })}</span><Icon id="chevron" />
          </Button>
        : tryButton}
    </div>
  )
}

/** The video and our bar under it; keyed on the clip, so a new clip starts at 0. */
function ClipVideo({ base, clip, autoPlay, rate, onRate, muted, onMuted, subs, onSubs, aspect, onAspect, onSeen }: {
  base: string
  clip: Clip
  autoPlay: boolean
  rate: Speed
  onRate: (r: Speed) => void
  muted: boolean
  onMuted: (m: boolean) => void
  subs: boolean
  onSubs: (on: boolean) => void
  aspect: number
  onAspect: (a: number) => void
  onSeen: () => void
}) {
  const C = appConfig.copy.ueben.player
  // the element follows the bar's speed and sound – a fresh one too, before it plays
  const videoRef = useMediaPlayback<HTMLVideoElement>(rate, muted)
  const frame = useRef<HTMLDivElement>(null)
  const [playing, setPlaying] = useState(false)
  const [t, setT] = useState(0)
  const [trackRef, cue] = useCueLine(subs)
  const segs = segments(clip)
  const dur = () => (videoRef.current && Number.isFinite(videoRef.current.duration) ? videoRef.current.duration : clip.dur)

  const toggle = () => {
    const v = videoRef.current
    if (!v) return
    if (v.paused) void v.play().catch(() => setPlaying(false))
    else v.pause()
  }
  const seek = (to: number) => {
    const v = videoRef.current
    if (!v) return
    v.currentTime = to
    setT(to)
    if (v.paused) void v.play().catch(() => setPlaying(false))
  }
  // the frame (video + bar) goes full screen, so the bar stays; an iPhone only lets the video
  const fullscreen = () => {
    const f = frame.current
    const v: (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null = videoRef.current
    if (document.fullscreenElement) void document.exitFullscreen()
    else if (f?.requestFullscreen) void f.requestFullscreen()
    else v?.webkitEnterFullscreen?.()
  }

  const now = segs.findIndex((g) => t < g.end)
  return (
    <div className={s.stage}>
      <div className={s.frame} ref={frame} style={{ '--aspect': aspect } as CSSProperties}>
        <video
          ref={videoRef} className={s.video} src={clipUrl(base, clip.video)} crossOrigin="anonymous"
          poster={clip.poster ? clipUrl(base, clip.poster) : undefined}
          width={1180} height={820} playsInline preload="metadata" autoPlay={autoPlay}
          onClick={toggle}
          onLoadedMetadata={(e) => {
            const v = e.currentTarget
            if (v.videoWidth && v.videoHeight) onAspect(v.videoWidth / v.videoHeight)
          }}
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
          onTimeUpdate={(e) => {
            const at = e.currentTarget.currentTime
            setT(at)
            if (reachedSeen(at, dur())) onSeen()
          }}
          onEnded={() => { setPlaying(false); onSeen() }}
        >
          {/* read by useCueLine; we draw its line (.cue) – the browser never paints a cue */}
          {clip.vtt && <track ref={trackRef} kind="subtitles" srcLang="de" src={clipUrl(base, clip.vtt)} />}
        </video>
        {cue && <p className={s.cue}>{cueParts(cue).map((p, i) => p.bold ? <b key={i}>{p.text}</b> : <Fragment key={i}>{p.text}</Fragment>)}</p>}
        <div className={s.bar}>
          <IconButton label={playing ? C.pause : C.play} variant="secondary" className={s.play} onClick={toggle}>
            <Icon id={playing ? 'pause' : 'play'} />
          </IconButton>
          <div className={s.segs}>
            {segs.map((g, i) => {
              const fill = t >= g.end ? 100 : t <= g.start ? 0 : (100 * (t - g.start)) / (g.end - g.start)
              return (
                <button key={i} type="button" className={cx(s.seg, i === now && s.segNow)} style={{ flexGrow: Math.max(1, g.end - g.start) }}
                  aria-label={fillTemplate(C.step, { n: i + 1, steps: segs.length })} onClick={() => seek(g.start)}>
                  <i><b style={{ width: `${fill}%` }} /></i>
                </button>
              )
            })}
          </div>
          <span className={s.time}>{clock(t)} / {clock(clip.dur)}</span>
          <Button variant="quiet" className={s.ctl} aria-label={`${C.speed} ${rate}×`} onClick={() => onRate(SPEEDS[(SPEEDS.indexOf(rate) + 1) % SPEEDS.length])}>{rate}×</Button>
          {clip.vtt && <Button variant="quiet" className={s.ctl} aria-label={C.subtitles} aria-pressed={subs} onClick={() => onSubs(!subs)}>{C.subtitlesShort}</Button>}
          <IconButton label={muted ? C.soundOn : C.soundOff} onClick={() => onMuted(!muted)}><Icon id={muted ? 'sound-off' : 'sound'} /></IconButton>
          <IconButton label={C.fullscreen} onClick={fullscreen}><Icon id="fullscreen" /></IconButton>
        </div>
      </div>
    </div>
  )
}
