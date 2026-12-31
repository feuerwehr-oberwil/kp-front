import { Button } from './Button'
import { LoadingStatus, ShellLoader } from './ShellLoader'
import { useCallback, useEffect, useState } from 'react'
import { Icon } from '../lib/icons'
import { appConfig } from '../config/appConfig'
import { ApiError } from '../lib/api'
import { toast } from '../lib/ui'
import { Sheet } from '../lib/overlays'
import { fillTemplate } from '../lib/format'
import { OnOff } from './Segmented'
import { personnelSyncExecute, personnelSyncPreview, type PersonnelSyncPreview, type PersonnelSyncResult } from '../lib/incidents'

// Editor-only provider sync: fetch a read-only preview (new /
// updated / unchanged / stale), let the EL confirm — including whether to deactivate stale
// members — then execute and report what was applied. Never hard-deletes; stale people are
// only ever hidden, so old incidents/reports keep resolving their names.
export function PersonnelSyncDialog({ provider, onClose, onSynced }: { provider: string; onClose: () => void; onSynced: () => void }) {
  const ps = appConfig.copy.personnelSync
  const [preview, setPreview] = useState<PersonnelSyncPreview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [deactivateStale, setDeactivateStale] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<PersonnelSyncResult | null>(null)

  const read = useCallback(() => personnelSyncPreview()
    .then(setPreview, (e: unknown) => setError(e instanceof Error ? e.message : ps.unknownError))
    .finally(() => setLoading(false)), [ps])
  useEffect(() => { void read() }, [read])
  const again = () => { setError(null); setLoading(true); void read() }

  // the inline line is for the PREVIEW that did not load; a sync that fails is said by a toast and
  // leaves the sheet as it stood, so «Synchronisieren» is right there again (duck sweep FEEDBACK.12)
  const run = async () => {
    setBusy(true)
    try {
      const res = await personnelSyncExecute(deactivateStale)
      setResult(res)
      onSynced()
    } catch (e: unknown) {
      // our clock ran out, the run goes on at the server: the list below shows what it did
      if (e instanceof ApiError && e.timedOut) {
        toast(ps.stillRunning, { icon: 'info' })
        onSynced()
        onClose()
        return
      }
      toast(e instanceof Error ? e.message : ps.syncFailed, { icon: 'warn', tone: 'fail' })
    } finally {
      setBusy(false)
    }
  }

  const counts = preview && [
    { n: preview.new.length, label: ps.countNew },
    { n: preview.updated.length, label: ps.countUpdated },
    { n: preview.unchanged.length, label: ps.countUnchanged },
    { n: preview.stale.length, label: fillTemplate(ps.countStale, { provider }) },
  ]

  // `fit`: the body is four count tiles, a checkbox and two buttons — the fixed 800px frame
  // would be mostly empty space.
  return (
    <Sheet open onClose={onClose} fit title={fillTemplate(ps.title, { provider })}>
      {loading ? (
        <p className="ip-note"><LoadingStatus>{fillTemplate(ps.querying, { provider })}</LoadingStatus></p>
      ) : error && !result ? (
        <>
          <p className="ip-note"><Icon id="warn" /> {error}</p>
          <div className="ip-actions"><Button icon={<Icon id="rotate" />} onClick={again}>{appConfig.copy.capture.retry}</Button></div>
        </>
      ) : result ? (
        <>
          <p className="ip-note"><Icon id="check" /> {ps.done}</p>
          <ul className="psync-result">
            <li>{fillTemplate(ps.resultCreated, { n: result.created })}</li>
            <li>{fillTemplate(ps.resultUpdated, { n: result.updated })}{result.reactivated ? fillTemplate(ps.resultReactivated, { n: result.reactivated }) : ''}</li>
            <li>{fillTemplate(ps.resultUnchanged, { n: result.unchanged })}</li>
            <li>{fillTemplate(ps.resultDeactivated, { n: result.deactivated })}</li>
          </ul>
          {/* no «✓ Fertig» (29.09.2026): the sync is DONE, the line above says so with its ✓, and a
              primary that only closes was a second ✕ — the sheet's ✕ and swipe close it */}
        </>
      ) : preview ? (
        <>
          <ul className="psync-counts">
            {counts!.map((c) => (
              <li key={c.label}><b>{c.n}</b> <span>{c.label}</span></li>
            ))}
          </ul>
          {/* ONE yes/no about the whole sync, not a pick among items — so the app's one binary
              idiom, `OnOff` «Aus | An» (28.09.2026), and not the one native checkbox left on a
              sheet (docs/ui-conventions.md · Editor sheets: one control per kind of question) */}
          {preview.stale.length > 0 && (() => {
            const label = fillTemplate(ps.staleHide, { n: preview.stale.length, provider })
            return (
              <div className="psync-stale">
                <span>{label}</span>
                <OnOff ariaLabel={label} value={deactivateStale} onChange={setDeactivateStale} />
              </div>
            )
          })()}
          <div className="ip-actions">
            <button className="ip-btn" onClick={onClose} disabled={busy}>{appConfig.copy.cancel}</button>
            <button className="ip-btn primary" onClick={() => void run()} disabled={busy}>
              {busy ? <ShellLoader /> : <Icon id="rotate" />}{busy ? ps.syncing : ps.sync}
            </button>
          </div>
        </>
      ) : null}
    </Sheet>
  )
}
