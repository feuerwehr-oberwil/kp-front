// «Beilagen» on the capture page.
// the photos that belong to the RAPPORT — an Ausweis, a Schaden. The poster is where
// the paperwork gets done, so this is where they are added; they print at the end of
// the Rapport, large enough to read (backend/app/report). Only photos, only this
// Einsatz — see the capture router's key set.

import { appConfig } from '../config/appConfig'
import { fillTemplate, stripUnprintable } from '../lib/format'
import { Icon } from '../lib/icons'
import { IconButton } from '../components/Button'
import { ShellLoader } from '../components/ShellLoader'
import type { Workspace } from '../lib/incidents'
import type { CaptureAction } from '../lib/captureClient'
import { AccSection } from './AccSection'
import { useFieldDraft } from '../lib/useFieldDraft'
import type { WaitingPhoto } from '../lib/useWaitingPhotos'


/** the shell's wiring for one section (CaptureApp owns which one is open) */
type Shell = { open: boolean; onToggle: () => void; sectionRef: (el: HTMLElement | null) => void }

type Props = Shell & {
  busy: boolean
  attachments: { id: string; url: string; caption?: string }[]
  /** a batch upload is running (CaptureApp · addBeilagen) */
  uploading: boolean
  /** the photos still on this phone (lib/useWaitingPhotos) */
  waiting: WaitingPhoto[]
  /** …which could not store them: they go when the page closes */
  unkept: boolean
  addBeilagen: (files: File[]) => Promise<void>
  /** the bin: removes it and offers «Rückgängig» (CaptureApp · removeBeilage) */
  removeBeilage: (a: { id: string; url: string; caption?: string }) => void
  run: (action: CaptureAction) => Promise<Workspace | null>
}

/** A photo's caption, written when it is left – also when it goes without a blur, the page left or
 *  the section closed under it (lib/useFieldDraft, UX pattern sweep 29.11.2026). */
function CaptionField({ saved, write, label, disabled }: { saved: string; write: (v: string) => void; label: string; disabled: boolean }) {
  const draft = useFieldDraft(saved, write)
  return (
    <input className="cv-input" value={draft.value} placeholder={label} aria-label={label} disabled={disabled}
      onChange={(e) => draft.change(e.target.value)} onBlur={draft.commit} />
  )
}

/** The Beilagen section: the photos with their captions, and the picker. */
export function BeilagenSection({ open, onToggle, sectionRef, busy, attachments, uploading, waiting, unkept, addBeilagen, removeBeilage, run }: Props) {
  const C = appConfig.copy.capture
  return (
    <AccSection open={open} label={C.beilagenHead}
      sub={attachments.length ? fillTemplate(C.beilagenCount, { n: attachments.length }) : C.beilagenNone}
      onToggle={onToggle} sectionRef={sectionRef}>
      <div className="cv-beilagen">
        {attachments.length + waiting.length > 0 && (
          <ul className="cv-beilagen-list">
            {attachments.map((a) => (
              <li key={a.id}>
                <img src={a.url} alt="" />
                <CaptionField saved={a.caption ?? ''} label={C.beilagenCaption} disabled={busy}
                  write={(v) => {
                    const caption = stripUnprintable(v).trim()
                    if (caption === (a.caption ?? '')) return
                    void run({ kind: 'addAttachment', id: a.id, url: a.url, caption: caption || undefined })
                  }} />
                <IconButton className="cv-row-glyph" label={C.beilagenRemove} disabled={busy} onClick={() => removeBeilage(a)}>
                  <Icon id="trash" />
                </IconButton>
              </li>
            ))}
            {waiting.map((photo) => (
              <li key={photo.id}>
                {photo.preview && <img src={photo.preview} alt="" />}
                <span>{unkept ? C.photoUnkept : C.photoWaiting}</span>
              </li>
            ))}
          </ul>
        )}
        <label className={`ip-btn cv-beilagen-add${uploading ? ' busy' : ''}`}>
          {/* while the upload runs the control eats taps at 60% opacity — the house busy
              glyph says WHY instead of leaving a silently dead button (App.tsx idiom) */}
          {uploading ? <ShellLoader /> : <Icon id="photo" />}<span>{uploading ? C.beilagenBusy : C.beilagenAdd}</span>
          {/* ⚠️ `.file-picker` (02-base), never `display: none`: Safari opens a file chooser only for
              an input it renders – the label is the button, the input its keyboard way in */}
          <input type="file" className="file-picker" accept="image/*" multiple disabled={busy || uploading}
            onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ''; if (files.length) void addBeilagen(files) }} />
        </label>
      </div>
    </AccSection>
  )
}
