// Small shared pieces of the Objektbesuche surface: the head, a section eyebrow, dates, photos.

import { useState, type ReactNode } from 'react'
import { Icon } from '../../lib/icons'
import { IconButton } from '../Button'
import { MeldungenSign } from '../MeldungenSign'
import { appConfig } from '../../config/appConfig'
import { LoadingStatus } from '../ShellLoader'
import { useOv } from './ovContext'
import { usePhotoUrl } from './ovFormat'
import s from './ObjectVisits.module.css'

export function Head({ title, sub, subNode, onBack, actions, dialog = false }: {
  title: string
  sub?: string | null
  /** a second line that is a control of its own (the visit's status line) — replaces `sub` */
  subNode?: ReactNode
  onBack?: () => void
  actions?: ReactNode
  /** the head of a dialog over the page: no sign, the rows would come back behind the dialog */
  dialog?: boolean
}) {
  const C = appConfig.copy.objectVisits
  return (
    <div className={s.headBar} data-bar="">
      <header className={s.head}>
        {onBack && (
          <IconButton label={C.back} onClick={onBack}>
            <Icon id="chevron-left" />
          </IconButton>
        )}
        <div className={s.headTitles}>
          <h1>{title}</h1>
          {subNode ?? (sub && <p>{sub}</p>)}
        </div>
        {/* the messages put aside on this device, as in the Einsatz's bar */}
        {!dialog && <MeldungenSign bare />}
        {actions}
      </header>
    </div>
  )
}

export function Section({ title, count, aside, children }: { title: string; count?: number; aside?: string; children?: ReactNode }) {
  return (
    <>
      <h2 className={s.sec}>
        {title}
        {count != null && count > 0 && <span className={s.count}>{count}</span>}
        {aside && <span className={s.mono}>{aside}</span>}
      </h2>
      {children}
    </>
  )
}

/** A photo tile: the picture (ovFormat · usePhotoUrl), else a photo icon. `pending` = not yet on
 *  the server – the upload badge; `uploaded` = the server confirmed it holds the photo – a picture
 *  the device has no thumbnail of then shows the server's. */
export function Thumb({ visitId, attId, alt, pending, uploaded }: { visitId: string; attId: string; alt: string; pending?: boolean; uploaded?: boolean }) {
  const { url } = usePhotoUrl(visitId, attId, { uploaded })
  // a server thumbnail that cannot load (offline, refused) leaves the placeholder, not a broken img
  const [failed, setFailed] = useState<string | null>(null)
  const C = appConfig.copy.objectVisits
  return (
    <span className={s.thumb}>
      {url && failed !== url
        ? <img src={url} alt={alt} loading="lazy" onError={() => setFailed(url)} />
        : <Icon id="photo" className={s.thumbEmpty} />}
      {pending && (
        <span className={s.thumbBadge} title={C.photoPending} aria-label={C.photoPending}><Icon id="upload" /></span>
      )}
    </span>
  )
}

/** Something of this page that did not load, with the way to ask again. */
export function NotLoaded({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className="form-warn form-warn-amber form-warn-compact" role="status">
      <Icon id="warn" /><span className="form-warn-text">{text}</span>
      <button type="button" className="form-warn-act" onClick={onRetry}>{appConfig.copy.objectVisits.retry}</button>
    </div>
  )
}

/** Why the lists and objects are not here: still loading, never loaded on this device, or refused. */
export function CatalogueNote() {
  const { cat, reloadCatalogue } = useOv()
  const C = appConfig.copy.objectVisits
  if (cat === null) return <div className={s.loadingLine}><LoadingStatus>{C.loading}</LoadingStatus></div>
  if (cat.state === 'missing') {
    return (
      <div className={`form-warn form-warn-amber ${s.msg}`} role="status">
        <div className={s.msgHead}><Icon id="warn" /><span className={s.msgTitle}>{C.notPreparedTitle}</span></div>
        <p className={s.msgBody}>{C.notPreparedBody}</p>
        <div className={s.msgActs}><button type="button" className="form-warn-act" onClick={reloadCatalogue}>{C.retry}</button></div>
      </div>
    )
  }
  if (cat.state !== 'refused') return null
  return (
    <div className={`form-warn ${s.msg}`} role="status">
      <div className={s.msgHead}><Icon id="lock" /><span className={s.msgTitle}>{C.refusedTitle}</span></div>
      <p className={s.msgBody}>{cat.error.detail || C.refusedBody}</p>
    </div>
  )
}
