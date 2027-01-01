// The Rapport surface: the lazy ReportPreflight (Mindestangaben, Kroki framing, Beilagen,
// Abschluss). Split out of IncidentWorkspace (E1, 09.10.2026) verbatim; the Rapport's one write
// path (`saveReportMeta`) and the Abschluss (`confirmAndComplete`) stay in the workspace.

import { type ReactNode, type Dispatch, type SetStateAction, Suspense } from 'react'
import type { JSX } from 'react/jsx-runtime'
import { LoadingStatus } from '../components/ShellLoader'
import { appConfig } from '../config/appConfig'
import { servedUnderPa } from '../lib/auswertung'
import type { OpenConflict } from '../lib/attendanceConflict'
import type { ChecklistState } from '../lib/checklists'
import type { IncidentMeta } from '../lib/incidents'
import { mittelLineCount } from '../lib/mittel'
import type { AssignableRole } from '../lib/roleAssignment'
import type { useMediaQueue } from '../lib/useMediaQueue'
import type { useSymbols } from '../lib/useSymbols'
import type { ReportMeta, SaveReportMeta } from '../lib/workspace'
import type { HandoverSignature } from '../lib/handover'
import type { ReportSignature } from '../lib/reportSignature'
import type { Person, TimelineEvent, Trupp, AttendanceState, MittelEntry, Entity, Drawing, PlanDocument, LayerDef, Incident, MapCamera, BoardDoc, BuildingDoc, ReportAttachment, CaptionMode, ReactivateResult } from '../types'
import { useLiveValue, type LiveValue } from '../lib/liveValue'
import { ReportPreflight } from './lazySurfaces'
import type { useKpRueckDetails } from '../lib/useKpRueckDetails'
import type { WorkspaceMode } from './types'

export interface RapportSurfaceProps {
  mode: WorkspaceMode
  guarded: (surface: string, node: ReactNode, toMap?: boolean) => JSX.Element
  incidentMeta: IncidentMeta
  reportMeta: ReportMeta
  pickablePersonnel: Person[]
  presentIds: Set<string>
  timeline: TimelineEvent[]
  annotatedPlanCount: number
  allTrupps: Trupp[]
  attendance: AttendanceState
  mittel: MittelEntry[]
  entities: Entity[]
  drawings: Drawing[]
  media: ReturnType<typeof useMediaQueue>
  azIntervalMin: number
  azGraceSec: number
  checklists: ChecklistState
  planDocs: PlanDocument[]
  mapLayers: LayerDef[]
  sym: ReturnType<typeof useSymbols>
  incidentView: Incident
  /** where the Karte looks (IncidentWorkspace · camera): the Kroki's crop */
  camera: LiveValue<MapCamera>
  symbolCaptions: CaptionMode
  board: BoardDoc
  effBuilding: BuildingDoc | null
  captureUsage: { writes: number; lastAt: string | null } | null
  attachments: ReportAttachment[]
  canEditRapport: boolean
  /** sign the Rapport, open or closed (workspace/access · canSignRapport) */
  canSignRapport: boolean
  /** «Wieder öffnen» – the closed Rapport's strip offers it (absent where this session cannot) */
  onReactivateActive?: () => Promise<ReactivateResult>
  addAttachments: (files: File[]) => void
  captionAttachment: (id: string, caption: string) => void
  removeAttachment: (id: string) => void
  canShareLink: boolean
  running: boolean
  assignRole: (personId: string | undefined, role: AssignableRole, note?: string) => void
  assignTypedName: (name: string, role: AssignableRole, note?: string) => string | undefined
  saveReportMeta: SaveReportMeta
  canEditMeta: boolean
  onEditMeta: () => void
  setMode: Dispatch<SetStateAction<WorkspaceMode>>
  setRapportReturn: Dispatch<SetStateAction<boolean>>
  canWriteRecord: boolean
  resolveAttendanceConflict: (open: OpenConflict, choice: 0 | 1 | 'both') => void
  /** may close the Einsatz: the Rapport's green bands and its close (access · canCloseIncident) */
  canCloseIncident: boolean
  readOnly: boolean
  /** a Wiedergabe runs: `entities` / `drawings` are the replayed past (the scene says so) */
  replayActive: boolean
  confirmAndComplete: () => Promise<boolean>
  setJournalOpen: Dispatch<SetStateAction<boolean>>
  setJournalFromRapport: Dispatch<SetStateAction<boolean>>
  /** open the Verlauf on that row (a Verlauf photo in «Beilagen › Fotos») */
  showVerlaufRow: (rowId: string) => void
  reportSignatures: ReportSignature[]
  signRapport?: (sig: ReportSignature) => void
  /** the receiver's signatures under «Übergabe Einsatzort» (lib/handover), history included */
  handoverSignatures: HandoverSignature[]
  signHandover?: (sig: HandoverSignature) => void
  /** send what this device has not saved yet (useIncidentSync · syncNow) */
  saveNow: () => Promise<void>
  /** the Anzeigename of this session's login, for the line under «Kroki» on the print */
  loginName?: string
  /** a Rapport link's session, whose crew list is cut: reads that list again (components/useReportSignatures · useSignatureLock) */
  refreshCutCrew?: () => void
  /** what KP Rück says about the Einsatz (lib/useKpRueckDetails) */
  kpRueck: ReturnType<typeof useKpRueckDetails>
  /** put a photo of KP Rück into the Verlauf, and so into the Rapport */
  onTakeKpRueckPhoto: (id: string) => void
}

export function RapportSurface({
  mode, guarded, incidentMeta, reportMeta, pickablePersonnel, presentIds, timeline, annotatedPlanCount,
  allTrupps, attendance, mittel, entities, drawings, media, azIntervalMin, azGraceSec, checklists,
  planDocs, mapLayers, sym, incidentView, camera, symbolCaptions, board, effBuilding, captureUsage,
  attachments, canEditRapport, canSignRapport, onReactivateActive, addAttachments, captionAttachment, removeAttachment, canShareLink,
  running, assignRole, assignTypedName, saveReportMeta, canEditMeta, onEditMeta, setMode,
  setRapportReturn, canWriteRecord, resolveAttendanceConflict, canCloseIncident, readOnly, replayActive,
  confirmAndComplete, setJournalOpen, setJournalFromRapport, showVerlaufRow, reportSignatures, signRapport, handoverSignatures, signHandover, saveNow, loginName, refreshCutCrew,
  kpRueck, onTakeKpRueckPhoto,
}: RapportSurfaceProps) {
  const view = useLiveValue(camera)
  return (
    <>
      {mode === 'rapport' && guarded('rapport', (
        /* onEditDispatch leaves the preflight open so the Einsatzdaten wizard stacks on top
           (later in DOM, same z-index) — canceling it reveals the rapport again instead of a
           dead end. (Saving still remounts the workspace and returns to the map.) */
        <Suspense fallback={<div className="rp-backdrop"><div className="workspace-loading"><LoadingStatus size="surface">{appConfig.copy.loading}</LoadingStatus></div></div>}><ReportPreflight
          incident={incidentMeta}
          reportMeta={reportMeta}
          kpRueck={canEditRapport ? kpRueck : undefined}
          onTakeKpRueckPhoto={canEditRapport && canWriteRecord ? onTakeKpRueckPhoto : undefined}
          personnel={pickablePersonnel}
          presentIds={presentIds}
          events={timeline}
          annotatedPlanCount={annotatedPlanCount}
          // ⚠️ `allTrupps`, here and on the `trupps` prop below — the two places that print. A Trupp
          // taken off the Tafel was still under PA, and its readings, entry pressure and times are
          // exactly what the Atemschutz page exists to record (types · Trupp.removedAt).
          // ⚠️ …and PA only: this number decides whether the Atemschutz page is offered at all and
          // is printed in its own toggle («Atemschutz (3)»). A plain work squad never appears on
          // that page (lib/reportPdfDirect), so counting it would offer an empty page on an
          // Einsatz where nobody went under PA. «Under PA» is EVER, not now (auswertung ·
          // servedUnderPa, hunt 24.11.2026): a crew re-deployed without PA keeps the page.
          truppCount={allTrupps.filter(servedUnderPa).length}
          attendanceCount={Object.keys(attendance).length}
          mittelCount={mittelLineCount(mittel)}
          mittel={mittel}
          // ⚠️ What counts as «es wurde eine Lage gezeichnet» — and a LIVE vehicle does not.
          // Those entities arrive from GPS on their own, so on a station running Traccar the
          // Kroki was pre-selected on every Einsatz, including ones where nobody drew anything:
          // a page of the printed rapport showing three lorries on an empty map. Only what an
          // operator placed or drew is a reason to print a picture.
          mapContentCount={entities.filter((e) => !e.live).length + drawings.length}
          pendingMediaCount={media.pendingCount}
          attendance={attendance}
          trupps={allTrupps}
          contactIntervalMin={azIntervalMin}
          contactGraceSec={azGraceSec}
          checklists={checklists}
          plans={planDocs}
          scene={{ entities, drawings, layers: mapLayers, byName: sym.byName, center: incidentView.center, view: { center: view.center, zoom: view.zoom }, captionMode: symbolCaptions ?? 'auto', replay: replayActive }}
          board={board}
          building={effBuilding}
          captureUsage={captureUsage}
          attachments={attachments}
          attachmentStatus={media.statusOf}
          onAddAttachments={canEditRapport ? addAttachments : undefined}
          onCaptionAttachment={canEditRapport ? captionAttachment : undefined}
          onRemoveAttachment={canEditRapport ? removeAttachment : undefined}
          // the session that keeps the Rapport: it edits it while the Einsatz runs and signs it
          // open or closed (`closed` locks the form, owner 12.11.2026)
          canEdit={canEditRapport || canSignRapport}
          canShare={canShareLink}
          // a closed Einsatz's form is read-only; the Unterschriften card does not care
          closed={!running}
          // …whose strip offers the way back to editing
          onReopen={onReactivateActive}
          reportSignatures={reportSignatures}
          onSign={signRapport}
          handoverSignatures={handoverSignatures}
          onSignHandover={signHandover}
          saveNow={saveNow}
          loginName={loginName}
          refreshCutCrew={refreshCutCrew}
          onRolePicked={assignRole}
          // the Einsatzleiter / Rückmeldung pickers: a typed name is a Gast, so the EL named on
          // the front page of the rapport is on the Anwesenheit behind it even for a Nachbarwehr
          onAddGuest={canEditRapport ? assignTypedName : undefined}
          onSaveMeta={saveReportMeta}
          // dispatch data + Abschluss stay incident-level: PATCH /incidents is editor-only,
          // and archiving an Einsatz is not record-keeping (the el role reads both).
          onEditDispatch={canEditMeta ? onEditMeta : undefined}
          onOpenAnwesenheit={() => { setMode('anwesenheit'); setRapportReturn(true) }}
          onOpenMittel={() => { setMode('mittel'); setRapportReturn(true) }}
          onResolveConflict={canWriteRecord ? resolveAttendanceConflict : undefined}
          // Do NOT close the sheet here. On the real path the completion switches the active
          // Einsatz and this whole workspace unmounts, so closing it is redundant; on the demo
          // (and on any refusal) `completeRapport` returns early with a toast — and the sheet
          // had already been shut, so the operator lost their place for an action that never
          // happened. The «Abschliessen» confirm closes itself; that is the only thing that should.
          // ⚠️ The confirm (and the media flush that follows it) lives in `confirmAndComplete`
          // above, shared with the Einsatz-Menü row — one action, one dialog, one wording.
          onComplete={canCloseIncident && !readOnly ? confirmAndComplete : undefined}
          // «Im Verlauf ergänzen» is a write – only for a session that writes the record
          onFixTranscripts={canWriteRecord ? () => { setJournalOpen(true); setJournalFromRapport(true) } : undefined}
          // a Verlauf photo opens its row – reading, so for every session; closing the Verlauf
          // comes back here (JournalLayer · journalFromRapport)
          onShowEntry={(rowId) => { showVerlaufRow(rowId); setJournalFromRapport(true) }}
        /></Suspense>
      ))}
    </>
  )
}
