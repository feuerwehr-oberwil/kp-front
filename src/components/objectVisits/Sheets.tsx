// The two sheets of a visit: Foto (caption + what it belongs to, right after the camera) and
// Korrekturvorschlag. Phone bottom sheets through lib/overlays (Sheet, SheetFoot by `footer`).

import { useRef, useState } from 'react'
import { pointAtField } from '../../lib/pointAtField'
import { Icon } from '../../lib/icons'
import { Button } from '../Button'
import { appConfig } from '../../config/appConfig'
import { Menu, Sheet } from '../../lib/overlays'
import { MenuPick } from '../MenuPick'
import { LoadingStatus } from '../ShellLoader'
import { Segmented } from '../Segmented'
import { ONE_LINE } from '../../lib/fieldKeys'
import type { Item } from '../../lib/checklists'
import { newId } from '../../lib/ids'
import type { ProposalField, VisitPhoto, VisitProposal, VisitTemplate } from '../../objectVisits/types'
import { usePhotoUrl } from './ovFormat'
import { ListCard, ListRow } from '../ListRow'
import s from './ObjectVisits.module.css'

export function PhotoSheet({ visitId, photo, uploaded, preparing, stored, items, readOnly, onCaption, onItem, onRemove, onAnother, onClose }: {
  visitId: string
  /** null while the camera's file is being prepared */
  photo: VisitPhoto | null
  /** the photo is on the server (not pending) – a picture too large for this device shows its thumbnail */
  uploaded: boolean
  preparing: boolean
  /** true = the photo is in IndexedDB; false = only in this window; null = not known (an older photo) */
  stored: boolean | null
  items: Item[]
  readOnly: boolean
  onCaption: (caption: string) => void
  onItem: (itemId: string | null) => void
  onRemove: () => void
  onAnother: () => void
  onClose: () => void
}) {
  const C = appConfig.copy.objectVisits
  const GENERAL = '__general__'
  const options = [{ value: GENERAL, label: C.photoGeneral }, ...items.map((i) => ({ value: i.id, label: i.text }))]
  const current = photo?.item ?? GENERAL
  const setItem = (v: string) => onItem(v === GENERAL ? null : v)
  return (
    <Sheet
      open
      onClose={onClose}
      title={C.photoTitle}
      // a LIVE sheet – the caption and the pick are saved as they are made – so it ends on its ✕
      // and has no «Fertig» (docs/ui-conventions · editor sheets; duck sweep FEEDBACK.8, 17.11.2026)
      footer={readOnly ? undefined : (
        <Button icon={<Icon id="cam" />} onClick={onAnother} disabled={preparing}>{C.photoAnother}</Button>
      )}
    >
      {preparing || !photo
        ? <div className={s.preview}><div className={s.loadingLine}><LoadingStatus>{C.photoPreparing}</LoadingStatus></div></div>
        : <PhotoPreview visitId={visitId} attId={photo.id} alt={photo.caption} uploaded={uploaded} />}
      {photo && (readOnly
        ? (photo.caption && <p className={s.sumText} style={{ color: 'var(--ink)' }}>{photo.caption}</p>)
        : (
          <>
            <label className="ip-field">
              <span>{C.photoCaption}</span>
              <input className={s.input} value={photo.caption} placeholder={C.photoCaptionPlaceholder} maxLength={300}
                {...ONE_LINE} onChange={(e) => onCaption(e.target.value)} />
            </label>
            {items.length > 0 && (
              <div className="ip-field">
                <span>{C.photoBelongs}</span>
                {options.length <= 4
                  ? <Segmented ariaLabel={C.photoBelongs} options={options} value={current} onChange={setItem} />
                  : (
                    // past four the app's own menu, a tick on the current row — never a native
                    // <select> (docs/ui-conventions.md · Editor sheets; the line editor's «Gehört zu Trupp …» is the same pick)
                    <Menu
                      trigger={
                        <button type="button" className={`ip-input ${s.select}`} aria-label={C.photoBelongs}>
                          <span>{options.find((o) => o.value === current)?.label}</span>
                          <Icon id="chevron-down" className="chev" />
                        </button>
                      }
                      align="start"
                      items={options.map((o) => ({ label: <MenuPick label={o.label} on={o.value === current} />, onClick: () => setItem(o.value) }))}
                    />
                  )}
              </div>
            )}
            {stored === true && <p className={s.storedOk}><Icon id="check" />{C.photoStored}</p>}
            {stored === false && (
              <p className="form-warn form-warn-compact"><Icon id="warn" /><span className="form-warn-text">{C.photoNotStored}</span></p>
            )}
            <Button variant="danger" icon={<Icon id="trash" />} onClick={onRemove}>{C.photoRemove}</Button>
          </>
        ))}
    </Sheet>
  )
}

function PhotoPreview({ visitId, attId, alt, uploaded }: { visitId: string; attId: string; alt: string; uploaded: boolean }) {
  const { url, fallback, tooLarge } = usePhotoUrl(visitId, attId, { full: true, uploaded })
  // offline, the full picture of a released photo cannot load: the thumbnail on the device stands in
  const [failed, setFailed] = useState<string | null>(null)
  const src = failed === url && fallback ? fallback : url
  // a picture too large to decode here, with no server thumbnail (yet, or it cannot load): say so
  if (tooLarge && (!url || failed === url)) {
    return <div className={`${s.preview} ${s.previewNote}`}><Icon id="photo" /><span>{appConfig.copy.objectVisits.photoTooLarge}</span></div>
  }
  return <div className={s.preview}>{src && <img src={src} alt={alt} onError={() => setFailed(url)} />}</div>
}

const OTHER = '__other__'

export function ProposalSheet({ proposal, fields, asOf, onSave, onRemove, onClose }: {
  /** null = a new one */
  proposal: VisitProposal | null
  fields: ProposalField[]
  /** the catalogue's date — the «Bisher» value was true as of then */
  asOf: string | null
  onSave: (p: VisitProposal) => void
  onRemove?: (p: VisitProposal) => void
  onClose: () => void
}) {
  const C = appConfig.copy.objectVisits
  const known = proposal ? fields.find((f) => f.id === proposal.field) : undefined
  const [field, setField] = useState<string>(proposal ? (known ? known.id : OTHER) : fields[0]?.id ?? OTHER)
  const [otherLabel, setOtherLabel] = useState(proposal && !known ? proposal.label : '')
  const [current, setCurrent] = useState(proposal?.current ?? '')
  const [proposed, setProposed] = useState(proposal?.proposed ?? '')
  const [reason, setReason] = useState(proposal?.reason ?? '')
  const options = [...fields.map((f) => ({ value: f.id, label: f.label })), { value: OTHER, label: C.proposalOther }]
  const label = field === OTHER ? otherLabel.trim() : fields.find((f) => f.id === field)?.label ?? ''
  const valid = !!label && !!proposed.trim()
  // a blocked «Speichern» points at what is missing (ui-conventions · F2, duck sweep ELEM.4)
  const otherRef = useRef<HTMLInputElement>(null)
  const proposedRef = useRef<HTMLInputElement>(null)
  const pointAtMissing = () => {
    const el = !label ? otherRef.current : proposedRef.current
    pointAtField(el?.closest<HTMLElement>('.ip-field') ?? el, { focus: el })
  }

  const save = () => {
    if (!valid) return
    onSave({
      id: proposal?.id ?? newId('ovp'),
      field: field === OTHER ? 'other' : field,
      label,
      ...(current.trim() ? { current: current.trim() } : {}),
      proposed: proposed.trim(),
      ...(reason.trim() ? { reason: reason.trim() } : {}),
      base: proposal?.base ?? { source: 'kp-front', asOf },
    })
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={C.proposalTitle}
      footer={(
        <>
          {proposal && onRemove && (
            <Button variant="danger" icon={<Icon id="trash" />} onClick={() => onRemove(proposal)}>{C.proposalRemove}</Button>
          )}
          <Button variant="primary" aria-disabled={!valid} onClick={valid ? save : pointAtMissing}>{C.proposalSave}</Button>
        </>
      )}
    >
      <div className="ip-field">
        <span>{C.proposalField}</span>
        <Segmented ariaLabel={C.proposalField} options={options} value={field} onChange={setField} />
      </div>
      {field === OTHER && (
        <label className="ip-field">
          <span>{C.proposalOtherLabel}</span>
          <input ref={otherRef} className={s.input} value={otherLabel} {...ONE_LINE} onChange={(e) => setOtherLabel(e.target.value)} />
        </label>
      )}
      <label className="ip-field">
        <span>{`${C.proposalCurrent} (${C.proposalCurrentHint})`}</span>
        <input className={`${s.input} ${s.dashed}`} value={current} {...ONE_LINE} onChange={(e) => setCurrent(e.target.value)} />
      </label>
      <label className="ip-field">
        <span>{C.proposalNew}</span>
        <input ref={proposedRef} className={s.input} value={proposed} {...ONE_LINE} onChange={(e) => setProposed(e.target.value)} />
      </label>
      <label className="ip-field">
        <span>{C.proposalReason}</span>
        <input className={s.input} value={reason} placeholder={C.proposalReasonPlaceholder} {...ONE_LINE} onChange={(e) => setReason(e.target.value)} />
      </label>
    </Sheet>
  )
}

/** «Checkliste wechseln» on a draft: the station's visit checklists and «Ohne Checkliste», the
 *  current one marked. Choosing hands the template (or null) up; the page asks before it drops answers. */
export function ChecklistSheet({ templates, current, onPick, onClose }: {
  templates: VisitTemplate[]
  current: VisitTemplate | null
  onPick: (t: VisitTemplate | null) => void
  onClose: () => void
}) {
  const C = appConfig.copy.objectVisits
  const isCurrent = (t: VisitTemplate | null) =>
    (t?.id ?? null) === (current?.id ?? null) && (t == null || (t.version ?? 0) === (current?.version ?? 0))
  const row = (t: VisitTemplate | null) => (
    // a PICK-ONE list (duck sweep LISTS.9): no row wears a ›, since a tap only chooses; the current
    // one is the trailing ✓ in the choice blue, its word for a screen reader – not a green tag
    <ListRow key={t?.id ?? '__none__'} lead={t ? <Icon id="checklist" /> : <span aria-hidden />} title={t ? t.title : C.noChecklist} sub={t?.subtitle}
      onClick={() => onPick(t)} aria-current={isCurrent(t) || undefined} chevron={false}
      end={isCurrent(t) && <span className={s.pickTick}><Icon id="check" /><span className="sr-only">{C.checklistCurrent}</span></span>} />
  )
  return (
    <Sheet open onClose={onClose} title={C.changeChecklist}>
      <p className={s.secNote}>{C.changeChecklistLead}</p>
      <ListCard>
        {templates.map(row)}
        {row(null)}
      </ListCard>
    </Sheet>
  )
}
