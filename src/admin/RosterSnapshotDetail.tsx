import { useState } from 'react'
import { apiPost, CONNECTOR_TIMEOUT_MS } from '../lib/api'
import { appConfig } from './adminAppConfig'
import { fillTemplate } from '../lib/format'
import { ConfirmButton, ResultChip, fmtDateTime } from './ui'
import { apiErrorText } from './apiErrors'

/** What the roster-snapshot run stored about itself — `connector_states.detail` for the
 *  `roster_snapshot` row (backend · roster_snapshot_ingest.status_json). Everything optional:
 *  a row that has never run, or an older build, serves less. */
export interface RosterSnapshotCounts {
  held?: boolean
  unchanged?: boolean
  stale?: boolean
  activeBefore?: number
  deactivationLimit?: number | null
  pendingDeactivations?: number
  /** deactivations waiting because the person is in a running Einsatz */
  postponed?: Array<{ display_name: string; reason: string }>
  unmatchedTotal?: number
  lastGood?: { generatedAt: string; count: number } | null
  /** how the roster was found: through the station index, or the direct roster source */
  via?: 'index' | 'direct'
  /** the station index of that run (backend · station_index.summary) */
  index?: {
    generatedAt: string
    files: Array<{ kind: string; schema: string; read: boolean; known: boolean }>
  } | null
  /** set when the run only attached the file's ids (`roster.snapshotApply: "identities"`) */
  mode?: 'identities'
  /** that run: people in the file, who is linked by name alone, who is inactive here */
  listed?: number
  nameOnly?: string[]
  inactiveHere?: string[]
  outcome?: {
    refused?: string | null
    matched?: number
    created?: number
    updated?: number
    deactivated?: number
    unmatched?: Array<{ display_name: string; reason: string }>
    unknown_ranks?: string[]
  } | null
}

/** What an identities-only run says, a line per question. Every name is spelled out: the lists are
 *  what somebody works through before other station files rely on the ids. */
function IdentityLines({ counts }: { counts: RosterSnapshotCounts }) {
  const C = appConfig.copy.admin.system
  const outcome = counts.outcome
  const named = (reason: string) =>
    (outcome?.unmatched ?? []).filter((u) => u.reason === reason).map((u) => u.display_name)
  const lists = [
    [C.snapIdNameOnly, counts.nameOnly ?? []],
    [C.snapIdNotFound, named('no_identity_match')],
    [C.snapIdAmbiguous, named('ambiguous_name')],
    [C.snapIdConflict, named('conflicting_identity')],
    [C.snapIdInactiveHere, counts.inactiveHere ?? []],
    [C.snapIdAbsent, named('absent_from_snapshot')],
  ] as const
  return (
    <>
      <p className="adm-card-cap">
        {fillTemplate(C.snapIdSummary, {
          matched: outcome?.matched ?? 0,
          total: counts.listed ?? 0,
          linked: outcome?.updated ?? 0,
        })}
      </p>
      {lists.map(([text, names]) => names.length > 0 && (
        <p key={text} className="adm-card-cap">{fillTemplate(text, { n: names.length, names: names.join(', ') })}</p>
      ))}
    </>
  )
}

/** How many unmatched names the cell spells out before «…». */
const NAMES_SHOWN = 5

/** The roster-snapshot connector's own lines under its status badge on System › Verbindungen.
 *
 *  ⚠️ The only roster-snapshot UI there is, on purpose (owner, 08.10.2026: «as little active
 *  changes as possible»): the source is set on Verbindungen like every credential, the policy
 *  (interval, deactivation cap) in the config document, and what a run did is read HERE. Two
 *  buttons, both admin-only server-side: «Jetzt abrufen», and — only while a run is held by the
 *  deactivation cap — «Abgänge übernehmen», which is the human decision the hold waits for. */
export function RosterSnapshotDetail({ counts, onReload }: {
  counts: RosterSnapshotCounts | null | undefined
  onReload: () => Promise<void> | void
}) {
  const C = appConfig.copy.admin.system
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null)
  const outcome = counts?.outcome ?? null
  const identities = counts?.mode === 'identities'
  const refused = outcome?.refused ?? null
  const unmatched = (outcome?.unmatched ?? []).filter((u) => u.reason !== 'inactive_in_snapshot')
  const unmatchedTotal = counts?.unmatchedTotal ?? unmatched.length
  const unknownRanks = outcome?.unknown_ranks ?? []
  // Kinds the index lists that this version does not read yet (vehicles, groups, …) — named,
  // so a station publishing ahead of its apps sees it rather than wondering.
  const notRead = (counts?.index?.files ?? []).filter((f) => !f.known).map((f) => f.kind)

  const run = async (force: boolean) => {
    setBusy(true)
    try {
      await apiPost('/api/personnel/snapshot/sync', { force }, undefined, CONNECTOR_TIMEOUT_MS)
      setResult({ tone: 'ok', text: C.snapRunOk })
    } catch (e) {
      setResult({ tone: 'err', text: apiErrorText(e, C.snapRunFailed) })
    } finally {
      await onReload()
      setBusy(false)
    }
  }

  return (
    <>
      {counts?.held && (
        <p className="adm-card-cap">
          {fillTemplate(C.snapHeldText, {
            n: counts.pendingDeactivations ?? 0,
            total: counts.activeBefore ?? 0,
            limit: counts.deactivationLimit ?? 0,
          })}
        </p>
      )}
      {identities && !refused && <IdentityLines counts={counts} />}
      {outcome && !refused && !identities && (
        <p className="adm-card-cap">
          {counts?.unchanged ? C.snapUnchanged : fillTemplate(C.snapSummary, {
            created: outcome.created ?? 0,
            updated: outcome.updated ?? 0,
            deactivated: outcome.deactivated ?? 0,
          })}
        </p>
      )}
      {counts?.held && unmatched.length > 0 && (
        <p className="adm-card-cap">
          {fillTemplate(C.snapHeldWho, {
            names: unmatched.slice(0, NAMES_SHOWN).map((u) => u.display_name).join(', ')
              + (unmatched.length > NAMES_SHOWN || unmatchedTotal > unmatched.length ? ' …' : ''),
          })}
        </p>
      )}
      {!counts?.held && !identities && unmatched.length > 0 && (
        <p className="adm-card-cap">
          {fillTemplate(C.snapUnmatched, {
            n: unmatched.length,
            names: unmatched.slice(0, NAMES_SHOWN).map((u) => u.display_name).join(', ')
              + (unmatched.length > NAMES_SHOWN || unmatchedTotal > unmatched.length ? ' …' : ''),
          })}
        </p>
      )}
      {(counts?.postponed?.length ?? 0) > 0 && (
        <p className="adm-card-cap">
          {fillTemplate(C.snapPostponed, { names: (counts?.postponed ?? []).map((p) => p.display_name).join(', ') })}
        </p>
      )}
      {unknownRanks.length > 0 && (
        <p className="adm-card-cap">{fillTemplate(C.snapUnknownRanks, { ranks: unknownRanks.join(', ') })}</p>
      )}
      {counts?.lastGood?.generatedAt && (
        <p className="adm-card-cap">{fillTemplate(C.snapFileDate, { time: fmtDateTime(counts.lastGood.generatedAt) })}</p>
      )}
      {counts?.stale && <p className="adm-card-cap">{C.snapStale}</p>}
      {counts?.index && (
        <p className="adm-card-cap">
          {fillTemplate(counts.via === 'index' ? C.snapViaIndex : C.snapIndexNoRoster, {
            time: fmtDateTime(counts.index.generatedAt),
          })}
          {notRead.length > 0 && ` ${fillTemplate(C.snapIndexNotRead, { kinds: notRead.join(', ') })}`}
        </p>
      )}
      <div className="adm-sys-actions">
        <button type="button" className="btn adm-int-btn adm-sys-nudge" disabled={busy} onClick={() => void run(false)}>
          {busy ? C.snapRunning : C.snapRunNow}
        </button>
        {counts?.held && (
          <ConfirmButton
            label={C.snapRelease}
            question={fillTemplate(C.snapReleaseQ, { n: counts.pendingDeactivations ?? 0 })}
            danger
            className="btn adm-danger-btn adm-sys-nudge"
            disabled={busy}
            onConfirm={() => void run(true)}
          />
        )}
        {result && <ResultChip tone={result.tone} onExpire={() => setResult(null)}>{result.text}</ResultChip>}
      </div>
    </>
  )
}
