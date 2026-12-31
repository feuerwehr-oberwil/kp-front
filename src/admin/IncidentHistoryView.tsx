import { useCallback, useEffect, useMemo, useState } from 'react'
import { deleteIncident, listAllIncidents, type IncidentMeta } from '../lib/incidents'
import { appConfig } from './adminAppConfig'
import { ConfirmCard } from '../lib/overlays/ConfirmCard'
import { useReadOnMount } from '../lib/firstReads'
import { Card, CopyChip, EmptyState, NotLoaded, StatusBadge, Table, fmtDateTime } from './ui'
import { fillTemplate } from '../lib/format'
import { apiGet, apiPost } from '../lib/api'
import type { Out } from '../lib/api/wire'
import { apiErrorText } from './apiErrors'

/** Herkunft in words – the backend stores a slug (`Incident.source`: 'manual', 'divera', an intake
 *  slug …) and printed it raw («MANUAL»). An unknown slug still shows as itself. */
const sourceLabel = (source: string) => appConfig.copy.admin.incidentHistory.sources[source] ?? source

type State = { kind: 'loading' } | { kind: 'error' } | { kind: 'ok'; data: IncidentMeta[] }

type ArchiveStatus = Out<'IncidentArchiveStatus'>
type ArchiveRow = ArchiveStatus['deliveries'][number]

const archiveTone = (state: ArchiveRow['state']) =>
  state === 'delivered' ? 'on' : state === 'failed' ? 'err' : state === 'paused' ? 'off' : 'warn'

/** «Ablage» (docs/incident-archive.md): where the Einsatz-Ablage stands for one Einsatz – per
 *  destination the state, the folder (copyable), the error while it fails and «Erneut
 *  versuchen»; «Ablegen» for a closed Einsatz the Ablage has not seen (closed before it was on).
 *  A completed pass with zero filed files is neutral, never «abgelegt». */
function ArchiveCell({ incident, rows, busy, onRetry }: { incident: IncidentMeta; rows: ArchiveRow[]; busy: boolean; onRetry: () => Promise<void> }) {
  const A = appConfig.copy.admin.incidentHistory.archive
  if (incident.is_exercise) return <span className="adm-ref-note">{A.exercise}</span>
  if (!rows.length) {
    if (!incident.is_archived) return <span className="adm-ref-note">{A.onClose}</span>
    return (
      <span className="adm-archive">
        <span className="adm-ref-note">{A.none}</span>
        <button type="button" className="btn adm-int-btn" disabled={busy} onClick={() => void onRetry()}>{A.file}</button>
      </span>
    )
  }
  return (
    <div className="adm-archive">
      {rows.map((r) => {
        const empty = r.state === 'delivered' && r.reportVersions === 0 && r.filedMedia === 0
        return (
          <div key={r.destination} className="adm-archive-row">
            <StatusBadge label="" state={empty ? A.empty : A.states[r.state]} tone={empty ? 'off' : archiveTone(r.state)} />
            {r.folders.map((f) => <CopyChip key={f} value={f} display={f.split('/').pop() ?? f} />)}
            {r.state === 'delivered' && !empty && r.reportVersions === 0 && <span className="adm-ref-note">{A.noReport}</span>}
            {r.state === 'failed'
              ? <NotLoaded failed message={r.lastError ?? A.none} onRetry={onRetry} running={busy} />
              : r.state !== 'delivered' && r.lastError && <span className="adm-archive-err">{r.lastError}</span>}
          </div>
        )
      })}
    </div>
  )
}

export function IncidentHistoryView() {
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [query, setQuery] = useState('')
  const [err, setErr] = useState<string | null>(null)
  // the Einsatz whose delete is being asked about – a modal, because this one cannot be re-created
  const [asking, setAsking] = useState<IncidentMeta | null>(null)
  const C = appConfig.copy.admin.incidentHistory
  // the Einsatz-Ablage's state per Einsatz; null = not switched on (or not readable), no column
  const [archive, setArchive] = useState<ArchiveStatus | null>(null)
  const loadArchive = useCallback(() => {
    apiGet<ArchiveStatus>('/api/admin/incident-archive').then(setArchive, () => setArchive(null))
  }, [])
  useEffect(loadArchive, [loadArchive])
  const archiveRows = useMemo(() => {
    const by = new Map<string, ArchiveRow[]>()
    for (const r of archive?.deliveries ?? []) by.set(r.incidentId, [...(by.get(r.incidentId) ?? []), r])
    return by
  }, [archive])
  /** the Einsätze whose delete or new filing runs */
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set())
  const working = (id: string, on: boolean) => setBusy((s) => on ? new Set(s).add(id) : new Set([...s].filter((other) => other !== id)))
  const retryArchive = async (incidentId: string) => {
    setErr(null)
    working(incidentId, true)
    try {
      await apiPost('/api/admin/incident-archive/retry', { incidentId })
    } catch (e) {
      setErr(apiErrorText(e, C.archive.retryFailed))
    } finally { working(incidentId, false) }
    loadArchive()
  }

  // every page – 500 is only the backend's page cap (lib/api/incidents · listAllIncidents)
  const load = useCallback(() => listAllIncidents().then((data) => setState({ kind: 'ok', data }), () => setState({ kind: 'error' })), [])
  useReadOnMount(load)

  /** Drop it from the list on success rather than refetching: the row is gone, and a reload
   *  would put a spinner over a table the admin is reading. A failure says so and keeps the row. */
  const remove = async (id: string) => {
    setErr(null)
    working(id, true)
    try {
      await deleteIncident(id)
      setState((cur) => (cur.kind === 'ok' ? { kind: 'ok', data: cur.data.filter((i) => i.id !== id) } : cur))
    } catch (e) {
      setErr(apiErrorText(e, C.deleteFailed))
    } finally { working(id, false) }
  }

  const rows = useMemo(() => {
    if (state.kind !== 'ok') return []
    const q = query.trim().toLocaleLowerCase()
    // the search finds what the row SAYS («manuell», «Übung») as well as the stored slug, and the
    // sender's Einsatz number (KP Rück's «14», Astra hunt kp-front-X5)
    return q ? state.data.filter((i) => [
      i.title, i.address, i.type, i.source, sourceLabel(i.source), i.is_exercise ? appConfig.copy.exerciseBadge : '',
      i.source_number, ...(i.kp_rueck_numbers ?? []),
    ].join(' ').toLocaleLowerCase().includes(q)) : state.data
  }, [query, state])

  return (
    <Card>
      {state.kind === 'loading' && <EmptyState loading message={C.loading} />}
      {state.kind === 'error' && <NotLoaded failed message={C.error} onRetry={load} />}
      {err && <EmptyState tone="err" message={err} />}
      {state.kind === 'ok' && (
        <>
          <input className="adm-input adm-view-filter" value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder={C.search} aria-label={C.search} />
          {rows.length === 0 ? <EmptyState message={query ? C.noMatches : C.none} /> : (
            <Table columns={[
              { key: 'date', label: C.started }, { key: 'incident', label: C.incident },
              { key: 'status', label: C.status }, { key: 'source', label: C.source },
              { key: 'report', label: C.report },
              ...(archive?.enabled ? [{ key: 'archive', label: C.archive.column }] : []),
              { key: 'updated', label: C.updated },
              { key: 'actions', label: C.actions },
            ]} className="adm-history-table">
              {rows.map((incident) => {
                // ⚠️ «abgeschlossen» = `is_archived`, as everywhere (ENT.9, 17.11.2026): a reopen keeps
                // `closed_at`, so `|| closed_at` called a running reopened Einsatz closed and offered a
                // «Löschen» the server answers with 409
                const closed = incident.is_archived
                return <tr key={incident.id}>
                  {/* `adm-time`, not `adm-mono`: a date is read as one token, so it stays on one
                      line, and tabular numerals line the columns up without the code face. */}
                  <td className="adm-time">{fmtDateTime(incident.started_at)}</td>
                  {/* an Übung says so in its row – it is the one kind that deletes while still open; the
                      app's one Übung tag (hatched + word, 13-incident `.ip-badge-exercise`), not an amber */}
                  <td className="adm-c-main"><span className="adm-ref-title">{incident.title}</span>
                    {incident.is_exercise && <span className="ip-badge ip-badge-exercise adm-history-exercise">{appConfig.copy.exerciseBadge}</span>}
                    {incident.address && <span className="adm-ref-note">{incident.address}</span>}</td>
                  {/* The badge carries no label of its own — the STATUS column already names it. */}
                  <td className="adm-c-side"><StatusBadge tone={closed ? 'off' : 'on'} label="" state={closed ? C.closed : C.open} /></td>
                  <td><span className="adm-view-badge adm-view-badge-muted">{sourceLabel(incident.source)}</span></td>
                  <td>{incident.report_done_at ? C.complete : C.incomplete}</td>
                  {archive?.enabled && <td>
                    <ArchiveCell incident={incident} rows={archiveRows.get(incident.id) ?? []} busy={busy.has(incident.id)} onRetry={() => retryArchive(incident.id)} />
                  </td>}
                  <td className="adm-time">{fmtDateTime(incident.updated_at)}</td>
                  {/* The backend's two doors, mirrored: an Übung (created as one, never marked
                      real) is disposable and goes in any state, a real Einsatz only once it is
                      CLOSED — archiving is the operator saying it is over, and the only moment
                      «löschen» is a decision rather than an accident. A running Einsatz is
                      refused server-side either way (409). */}
                  <td className="adm-c-act">
                    {closed || (incident.is_exercise && incident.exercise_since_creation) ? (
                      <button type="button" className="btn adm-danger-btn" disabled={busy.has(incident.id)} aria-busy={busy.has(incident.id) || undefined}
                        aria-label={fillTemplate(C.deleteAria, { title: incident.title })}
                        onClick={() => setAsking(incident)}>{C.delete}</button>
                    ) : <span className="adm-ref-note">{C.deleteOpenHint}</span>}
                  </td>
                </tr>
              })}
            </Table>
          )}
        </>
      )}
      {/* ⚠️ A modal, not ConfirmButton's inline Ja/Nein: deleting an Einsatz takes its Verlauf,
          Prüfkette and media with it and nothing brings them back (guard ∝ consequence – a
          re-uploadable checklist file already gets a Sheet). The backdrop and Esc cancel. */}
      <ConfirmCard
        open={asking != null}
        title={C.deleteTitle}
        message={asking ? fillTemplate(C.deleteQuestion, { title: asking.title }) : ''}
        note={C.deleteNote}
        confirmLabel={C.delete}
        cancelLabel={appConfig.copy.admin.common2.cancel}
        danger
        onResolve={(confirmed) => {
          const target = asking
          setAsking(null)
          if (confirmed === true && target) void remove(target.id)
        }}
      />
    </Card>
  )
}
