// The Verlauf layer, app-level so it opens over every surface: the drawer (with its delivery
// notice), the Durchhören player and the «Eintrag» composer. Split out of IncidentWorkspace (E1,
// 09.10.2026) verbatim; the rows themselves are written by the workspace (addJournal,
// addPlayerEntry, the reminders), which hands its writers in as props.

import { Suspense, type Dispatch, type ReactElement, type ReactNode, type RefObject, type SetStateAction } from 'react'
import { Journal } from '../components/Journal'
import { SurfaceBoundary } from '../components/SurfaceBoundary'
import { type JournalDraft, JournalComposer } from '../components/JournalComposer'
import { JournalDeliveryNotice } from '../components/JournalDeliveryNotice'
import { appConfig } from '../config/appConfig'
import { combinedSyncStatus } from '../lib/combinedSyncStatus'
import { type IncidentMeta, uploadMedia } from '../lib/incidents'
import type { JournalLink } from '../lib/journalLinks'
import type { PartnerTimes } from '../lib/partnerOrgs'
import type { PhotoPlacement } from '../lib/photoGeo'
import { useShutSave } from '../lib/shutSave'
import { undoToast } from '../lib/ui'
import { useAuditView, type useAuditEvents } from '../lib/useAuditEvents'
import type { useJournal } from '../lib/useJournal'
import type { useMediaQueue } from '../lib/useMediaQueue'
import type { useReminders } from '../lib/useReminders'
import type { useSharedIn } from '../lib/native/useSharedIn'
import type { LiveTargets } from '../lib/verlauf'
import type { PartnerContact } from '../lib/workspace'
import type { TimelineEvent, PlanDocument } from '../types'
import type { WrittenRow } from './useJournalWriters'
import { AudioPlayerSheet } from './lazySurfaces'

export interface JournalLayerProps {
  journalOpen: boolean
  /** a wide screen: the Verlauf stands beside the work (Overlay · beside) */
  journalBeside: boolean
  journalClose: RefObject<(() => void) | null>
  guarded: (surface: string, node: ReactNode, toMap?: boolean) => ReactElement
  journal: ReturnType<typeof useJournal>
  auditDelivery: ReturnType<typeof useAuditEvents>
  closedRefusedTotal: number
  /** saves a wider role left on this device that this session cannot push (useLifecycleElsewhere) */
  workspaceRoleParked: number
  exportEntries: () => void
  journalVocab: JournalLink[]
  timeline: TimelineEvent[]
  incidentMeta: IncidentMeta
  planDocs: PlanDocument[]
  /** what still exists in the Einsatz (lib/verlauf · liveTargets) – which rows are a jump */
  journalLive: LiveTargets
  focusEvent: (e: TimelineEvent) => void
  replayActive: boolean
  replayAtMs: number | null
  seekToEvent: (e: TimelineEvent) => void
  journalLandOn: { id: string; nonce: number } | null
  setJournalOpen: Dispatch<SetStateAction<boolean>>
  setJournalLandOn: Dispatch<SetStateAction<{ id: string; nonce: number } | null>>
  journalFromRapport: boolean
  setJournalFromRapport: Dispatch<SetStateAction<boolean>>
  openRapport: () => void
  readOnly: boolean
  enterReplay: () => void
  reminders: ReturnType<typeof useReminders>
  /** the Rapport's Partnerorganisationen (Journal · partners), none in the Wiedergabe */
  partners: readonly PartnerContact[] | undefined
  /** absent without the right to edit the Rapport, for example on an Atemschutz link */
  setPartnerTimes?: (org: string, over: PartnerTimes) => void
  setNoteOn: Dispatch<SetStateAction<{ id: string; text: string } | null>>
  setComposerOpen: Dispatch<SetStateAction<boolean>>
  reRaisePendenz: (reminderId: string, mins: number) => void
  media: ReturnType<typeof useMediaQueue>
  setPlayer: Dispatch<SetStateAction<{ row: TimelineEvent; seekSec?: number } | null>>
  photoOnMap: (row: Pick<TimelineEvent, 'photoUrl' | 'photoUrls' | 'id' | 'photoGeo'>, i: number) => PhotoPlacement | null
  tacticalLocked: boolean
  placePhotos: (row: Pick<TimelineEvent, 'photoUrl' | 'photoUrls' | 'id' | 'photoGeo'>, only?: number) => void
  showPhotoOnMap: (entityId: string) => void
  player: { row: TimelineEvent; seekSec?: number } | null
  isEditor: boolean
  addPlayerEntry: (text: string, atIso: string) => string
  composerOpen: boolean
  /** the session may write nothing (access · roleReadOnly): no composer mounts, whatever asked
   *  for one – the checklist's «Verlauf» link reached it past every other gate (RBAC audit V4) */
  roleReadOnly: boolean
  addJournal: (d: JournalDraft) => Promise<WrittenRow>
  /** what another app shared into the phone app and the person decides on */
  sharedIn: ReturnType<typeof useSharedIn>
  noteOn: { id: string; text: string } | null
  /** a link session (access · linkScoped): every link is refused the audio peaks, so its player
   *  draws the flat bar without asking */
  linkScoped: boolean
  /** the Verlauf's «von der Tafel»: open the «Aufträge / Pendenzen» page (workspace/useTafelPendenzen) */
  openTafelPendenzen?: () => void
  /** «Trupp N» in a row: the Atemschutz board at that Trupp's card (IncidentWorkspace · showTrupp) */
  showTrupp?: (truppId: string) => void
  /** the Trupps in Notfall as a sentence names them (lib/notfall · notfallTerms) – the composer
   *  offers no open Pendenz on a sentence that names one */
  notfallNames: readonly string[]
}

export function JournalLayer({
  journalOpen, journalBeside, journalClose, guarded, journal, auditDelivery, closedRefusedTotal, workspaceRoleParked, exportEntries, journalVocab,
  timeline, incidentMeta, planDocs, journalLive, focusEvent, replayActive, replayAtMs, seekToEvent, journalLandOn,
  setJournalOpen, setJournalLandOn, journalFromRapport, setJournalFromRapport, openRapport, readOnly,
  enterReplay, reminders, partners, setPartnerTimes, setNoteOn, setComposerOpen, reRaisePendenz, media, setPlayer, photoOnMap,
  tacticalLocked, placePhotos, showPhotoOnMap, player, isEditor, addPlayerEntry, composerOpen, roleReadOnly,
  addJournal, sharedIn, noteOn, linkScoped, openTafelPendenzen, showTrupp, notfallNames,
}: JournalLayerProps) {
  // the audit outbox's counts, read here and not by the workspace (useAuditEvents · useAuditView):
  // an event queued or delivered renders this layer, which is nothing while the Verlauf is shut
  const audit = useAuditView(auditDelivery)
  // «J» and a presenter shut the Verlauf from outside: its open correction is saved then too
  useShutSave(journalOpen)
  return (
    <>
      {/* unified Verlauf + quick-add — rendered app-level so both open over either surface,
          and AFTER the Rapport sheet so its checklist row can stack the Verlauf on top */}
      {journalOpen && guarded('journal', (
        <Journal
          beside={journalBeside}
          closeRef={journalClose}
          deliveryNotice={<JournalDeliveryNotice
            status={combinedSyncStatus(journal.syncStatus, audit.status)}
            // Verlauf rows, not rows plus their audit events (JournalDeliveryNotice · count)
            count={journal.unsentIds.size || audit.pendingCount + audit.rejectedCount}
            refused={audit.refusedCount + workspaceRoleParked}
            closedRefused={closedRefusedTotal}
            onRetry={async () => { await Promise.all([journal.retry(), auditDelivery.retry()]) }}
            onExport={exportEntries}
          />}
          vocab={journalVocab}
          events={timeline}
          closedAt={incidentMeta.closed_at}
          plans={planDocs}
          live={journalLive}
          onSelect={focusEvent}
          replayAtMs={replayActive ? replayAtMs : null}
          onSeekTo={replayActive ? seekToEvent : undefined}
          landOn={journalLandOn}
          // ⚠️ The landing is CONSUMED on close. The drawer remounts every time it opens, so the
          // «already landed» guard inside it resets — and a stale `landOn` left lying around
          // meant the next ordinary open (TopBar, checklist, Rapport) silently jumped to
          // whatever row the Wiedergabe caption had pointed at, possibly hours ago.
          // …and the way back to the Rapport only where the drawer covered it: beside the work the
          // operator has gone on to another page meanwhile.
          onClose={() => { setJournalOpen(false); setJournalLandOn(null); if (journalFromRapport) { setJournalFromRapport(false); if (!journalBeside) openRapport() } }}
          onTranscript={!readOnly ? (id, transcript) => journal.appendPatch(id, { transcript: transcript.trim() }) : undefined}
          onReplay={!replayActive ? () => { setJournalOpen(false); enterReplay() } : undefined}
          openReminders={reminders.open}
          partners={partners}
          onPartnerTimes={setPartnerTimes}
          onOpenTafel={openTafelPendenzen}
          // the drawer steps aside for the board it sends you to, landing consumed as on close –
          // beside the work it covers nothing and stays
          onShowTrupp={showTrupp && ((id) => { if (!journalBeside) { setJournalOpen(false); setJournalLandOn(null) } showTrupp(id) })}
          onReminderTick={!readOnly ? reminders.setDone : undefined}
          // tap a Pendenz → write a Meldung on it. The Verlauf steps aside so the composer is
          // not stacked on a drawer the operator can no longer see behind it.
          // ⚠️ The Verlauf STAYS OPEN behind it. Closing it meant that finishing a Meldung — or
          // thinking better of it — dropped you back onto the map, away from the list you were
          // working through; and at a Lagerapport you write several in a row. The composer is a
          // modal above the drawer (z 81 over 61), so nothing is lost behind it.
          onReminderNote={!readOnly ? (r) => {
            setNoteOn({ id: r.id, text: r.text })
            setComposerOpen(true)
          } : undefined}
          onReminderAgain={!readOnly && !replayActive ? reRaisePendenz : undefined}
          mediaStatusOf={media.statusOf}
          // only while the notice says they wait: an in-flight row is no news (JournalDeliveryNotice)
          unsentIds={['offline', 'error'].includes(combinedSyncStatus(journal.syncStatus, audit.status)) ? journal.unsentIds : undefined}
          onOpenPlayer={(e, seekSec) => setPlayer({ row: e, seekSec })}
          onEditText={!readOnly ? (id, text) => journal.appendPatch(id, { textEdit: text }) : undefined}
          onEditTime={!readOnly ? (id, at) => journal.appendPatch(id, { atEdit: at }) : undefined}
          photoPlacement={photoOnMap}
          onPhotoPlace={!tacticalLocked && !replayActive ? (e) => placePhotos(e) : undefined}
          onPhotoShow={!replayActive ? showPhotoOnMap : undefined}
        />
      ))}
      {/* lazy (workspace/lazySurfaces): its chunk is warmed on idle; its own fault line, so a
          chunk that fails to load never takes the workspace down – its way out closes the player */}
      {player && (
        <SurfaceBoundary surface="player" onToMap={() => setPlayer(null)}><Suspense fallback={null}><AudioPlayerSheet
          row={player.row}
          events={timeline}
          readOnly={readOnly}
          // transcribing and deciding its segments is editor-only on the server (api/media)
          canTranscribe={isEditor}
          serverPeaks={!linkScoped}
          initialSeekSec={player.seekSec}
          // the same vocabulary the composer gets — «Eintrag an dieser Stelle» writes into the
          // same Verlauf, so it completes and marks names identically
          vocab={journalVocab}
          onAddEntry={!readOnly ? addPlayerEntry : undefined}
          // a voice memo's words land on the memo itself, as a transcript section at the
          // playhead — appended like every enrichment, never edited in place
          // no «erfasst» toast: the section appears at the playhead (toast diet, 17.11.2026)
          onAddSection={!readOnly ? (atSec, text) => {
            journal.appendPatch(player.row.id, { transcriptSection: { at: atSec, text } })
          } : undefined}
          // fixing a section replaces its words in place ('' removes it) — the recording is
          // the original, so no «korrigiert» mark and no new Verlauf line. Emptying one is a
          // removal and says so, with the way back (duck sweep FEEDBACK.3): the section comes back
          // as a fresh one at its old place. Verlauf patches are no ↶ step – the pill is the way back.
          onEditSection={!readOnly ? (sectionId, text) => {
            const rowId = player.row.id
            const was = text.trim() === ''
              ? journal.rows.find((r) => r.id === rowId)?.transcriptSections?.find((x) => x.id === sectionId)
              : undefined
            journal.appendPatch(rowId, { transcriptSectionEdit: { id: sectionId, text } })
            if (was) undoToast(appConfig.copy.journal.sectionRemoved, () => journal.appendPatch(rowId, { transcriptSection: { at: was.at, text: was.text } }), undefined, { glyph: 'trash', kind: 'journal-patch' })
          } : undefined}
          onPatchEntry={!readOnly ? (rowId, text) => journal.appendPatch(rowId, { textEdit: text }) : undefined}
          onRetractEntry={!readOnly ? (rowId) => {
            journal.appendPatch(rowId, { retracted: true })
            undoToast(appConfig.copy.journal.entryRemoved, () => journal.appendPatch(rowId, { retracted: false }), undefined, { glyph: 'trash', kind: 'journal-patch' })
          } : undefined}
          onClose={() => setPlayer(null)}
        /></Suspense></SurfaceBoundary>
      )}
      {composerOpen && !roleReadOnly && (
        <JournalComposer
          // everything this Einsatz has words for — Mannschaft, Mittel, Partnerorganisationen,
          // Fahrzeuge, Alarmgruppen. Typing three letters of any of them completes it.
          vocab={journalVocab}
          // …and this Einsatz's own rows, so the chips offered on an empty field are the phrases
          // that are actually being used tonight (lib/startChips)
          timeline={timeline}
          onSubmit={async draft => {
            if (draft.rowId) sharedIn.filing(draft.rowId)
            const written = await addJournal(draft)
            // only a share asks: its files leave the phone's box after this (lib/native/useSharedIn)
            return draft.rowId ? written.stored() : true
          }}
          onClose={() => { setComposerOpen(false); setNoteOn(null) }}
          shared={sharedIn.draft ?? undefined}
          onSharedSettled={sharedIn.settle}
          noteOn={noteOn ?? undefined}
          onClearNote={() => setNoteOn(null)}
          // …and the same list the Verlauf pins, so an entry being written can be attached to an
          // open item without going through the Verlauf at all — the sheet offers the ones the
          // sentence already names, and holds a picker for the rest.
          openPendenzen={reminders.open.map((r) => ({ id: r.id, text: r.text, urgent: !!r.urgent, createdAt: r.createdAt }))}
          onLinkPendenz={(pdz) => setNoteOn(pdz)}
          quietTerms={notfallNames}
          incidentStartAt={incidentMeta.started_at}
          uploadAudio={(blob, filename) => uploadMedia(incidentMeta.id, blob, 'audio', filename)}
        />
      )}
    </>
  )
}
