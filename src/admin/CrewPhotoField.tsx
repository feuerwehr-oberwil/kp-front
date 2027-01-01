import { useRef, useState } from 'react'
import { ShellLoader } from '../components/ShellLoader'
import { apiDelete, apiUpload } from '../lib/api'
import { prepareUploadImage } from '../lib/imagePrep'
import { appConfig } from './adminAppConfig'
import { apiErrorText } from './apiErrors'
import { ConfirmButton } from './ui'

/** More than the server keeps (backend · api/personnel_photos cuts a small square out of it). */
const UPLOAD_EDGE = 1600

/** «Foto» in a person's edit row: choose, replace, remove. Each acts at once, apart from «Speichern»;
 *  `onChanged` reads the photos again. Only for an active person – the server keeps none for others. */
export function CrewPhotoField({ personId, photo, onChanged }: { personId: string; photo?: string; onChanged: () => Promise<void> }) {
  const C = appConfig.copy.admin.roster
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const url = `/api/personnel/${personId}/photo`

  const run = async (act: () => Promise<unknown>) => {
    setBusy(true)
    setErr(null)
    try { await act(); await onChanged() } catch (e) { setErr(apiErrorText(e)) } finally { setBusy(false) }
  }
  const upload = (file: File) => run(async () => {
    const form = new FormData()
    form.append('file', await prepareUploadImage(file, UPLOAD_EDGE), 'photo.jpg')
    await apiUpload(url, form, 'PUT')
  })

  return (
    <div className="adm-field adm-photo" role="group" aria-label={C.photo}>
      <span className="adm-field-label">{C.photo}<span className="adm-field-hint">{C.photoHint}</span></span>
      <div className="adm-photo-row">
        {photo && <img className="adm-photo-img" src={`data:image/jpeg;base64,${photo}`} alt="" />}
        <input ref={input} type="file" accept="image/*" className="adm-file-hidden" aria-label={C.photo} disabled={busy}
          onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void upload(file) }} />
        <button type="button" className="btn adm-int-btn" disabled={busy} onClick={() => input.current?.click()}>
          {busy && <ShellLoader />}{photo ? C.photoReplace : C.photoAdd}
        </button>
        {photo && <ConfirmButton label={C.photoRemove} question={C.photoRemoveAsk} danger disabled={busy} onConfirm={() => void run(() => apiDelete(url))} />}
      </div>
      {err && <div className="adm-state adm-state-err">{err}</div>}
    </div>
  )
}
