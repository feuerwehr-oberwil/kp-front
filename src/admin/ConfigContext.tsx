import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { apiGet, apiPut, ApiError } from '../lib/api'
import { jsonEqual } from '../lib/jsonEqual'
import { appConfig } from './adminAppConfig'
import { Sheet } from '../lib/overlays'
import { EmptyState, RetryButton } from './ui'
import { UnlockSheet } from './AdminUnlock'
import { useReadOnMount } from '../lib/firstReads'
import { useLeaveGuard } from '../lib/useLeaveGuard'
import { apiErrorText, describeApiError, rejectedFieldLabel } from './apiErrors'
import {
  adoptSessionConfig,
  loadDeploymentConfig,
  applyDeploymentBranding,
  type DeploymentConfig,
} from '../lib/deploymentConfig'

// Shared editing state for the whole Konfiguration ("Station") area. The config is one
// document that the five Station pages each edit a facet of. Edits AUTOSAVE: a change is
// debounced and PUT automatically — there is no manual "Speichern". Dirty-tracking is
// against the last successfully-persisted snapshot, so a server projection that differs
// cosmetically can never wedge the indicator or trigger a save loop.

// ─── nested path helpers ──────────────────────────────────────────────────────

/** Every key path into `T` as a tuple – object keys by name, array elements by index. A value of
 *  unknown shape ends the path. `ConfigPath` below is the one in use: a path the document does
 *  not have is a compile error at the `set`/`getPath` call. */
type Path<T> = PathOf<NonNullable<T>>
type PathOf<T> = unknown extends T ? never
  : T extends readonly (infer E)[] ? readonly [number] | readonly [number, ...Path<E>]
  : T extends object ? { [K in keyof T & string]-?: readonly [K] | readonly [K, ...Path<T[K]>] }[keyof T & string]
  : never

/** The value at path `P` in `T`, as the type declares it there (absent and `null` included where
 *  the field allows them). */
type PathValue<T, P extends readonly unknown[]> = P extends readonly [infer K, ...infer R]
  ? PathValue<Child<NonNullable<T>, K>, R>
  : T
type Child<T, K> = T extends readonly (infer E)[] ? (K extends number ? E : never)
  : K extends keyof T ? T[K] : never

/** A path into the config document, and the value it holds. */
export type ConfigPath = Path<DeploymentConfig>
type ConfigValue<P extends ConfigPath> = PathValue<DeploymentConfig, P>
/** The paths whose value is a `V` (when set): `ConfigPathTo<number>` for a number box. */
export type ConfigPathTo<V> = PathTo<ConfigPath, V>
// ⚠️ `P` is bound to «some tuple», not to `ConfigPath`: with that bound the compiler compares each of
// the 300 paths with all others, which made 2.4 million types – most of the memory of the type check.
type PathTo<P extends readonly unknown[], V> = P extends unknown
  ? (NonNullable<PathValue<DeploymentConfig, P>> extends V ? P : never)
  : never

// Immutably set a nested path on the draft, creating intermediate containers as needed.
// Unedited siblings/branches are preserved verbatim (the PUT is a full-document replace).
//
// ⚠️ What a MISSING branch is created as is decided by the next key: a numeric key addresses an
// array element, so the container has to be an array. Creating `{}` for it and then writing key
// `0` produced an object keyed by index — `map.defaultView.center` left this file as
// `{"0": 8.1148}`, where the API requires a list (schemas.py · MapDefaultView), and because the
// PUT replaces the WHOLE document that one 422 also refused every other section's edits.
function setPath<P extends ConfigPath>(obj: DeploymentConfig, path: P, val: ConfigValue<P>): DeploymentConfig {
  type Node = Record<string | number, unknown>
  const next: Node = { ...obj }
  let cur = next
  for (let i = 0; i < path.length - 1; i++) {
    const k = path[i]
    const child = cur[k]
    cur[k] = child == null
      ? (typeof path[i + 1] === 'number' ? [] : {})
      : Array.isArray(child) ? [...child] : { ...(child as Node) }
    cur = cur[k] as Node
  }
  cur[path[path.length - 1]] = val
  return next as DeploymentConfig
}

/** Read a nested path of the config document (undefined-safe). */
export function getPath<const P extends ConfigPath>(
  obj: DeploymentConfig | null | undefined,
  path: P,
): ConfigValue<P> | undefined {
  let cur: unknown = obj
  for (const k of path) {
    if (cur == null) return undefined
    cur = (cur as Record<string | number, unknown>)[k]
  }
  // the walk follows `path`, which `ConfigPath` ties to the document's type
  return cur as ConfigValue<P> | undefined
}

// ─── context ───────────────────────────────────────────────────────────────────

/** The same settings, whatever the server adds of its own. */
const sameDocument = (a: DeploymentConfig, b: DeploymentConfig) => {
  const settings = ({ version: _v, integrations: _i, ...doc }: DeploymentConfig) => doc
  return jsonEqual(settings(a), settings(b))
}

const AUTOSAVE_DELAY_MS = 700
/** consecutive failures after which the autosave stops trying by itself (see SaveState.halted) */
const MAX_AUTOSAVE_FAILURES = 2

type SaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'ok' }
  /** ⚠️ Somebody else changed the config since this tab loaded it. NOT an error: nothing failed
   *  and nothing is lost — this tab's edits are still in the draft. It is a state that must
   *  STOP the autosave, because the whole point is that a full-document write no longer wins by
   *  default. «Übernehmen» re-sends on top of the newer document; reloading the page takes it. */
  | { kind: 'conflict' }
  /** ⚠️ The OTHER 409 (api/config · would_empty_sections): nothing moved on, and this tab's
   *  document is the current one — the write would simply leave a populated section empty. That
   *  is usually exactly what somebody just did (deleted the last Formular row, the last
   *  Partnerorganisation, cleared the Hilfe-Einleitung), so it is a QUESTION, not a failure: the
   *  same document goes back with `?force=true` on «Trotzdem leeren», and «Abbrechen» rolls the
   *  draft back to the stored one — otherwise the autosave would walk into the same refusal
   *  700 ms later, forever. `doc` is the exact body that was refused, so the confirmed re-send
   *  is the same write and not a later draft. */
  | { kind: 'empty-guard'; sections: string[]; doc: DeploymentConfig }
  /** `halted` = the autosave has GIVEN UP on THIS document and will not re-fire on its own.
   *  Without it the effect below re-ran on every `error → saving → error` cycle: one PUT every
   *  700 ms, for as long as the draft stayed invalid, with the chip flickering so fast the
   *  message could not be read — and «Erneut versuchen» was decorative, because it was already
   *  retrying. The draft is safe in memory either way; halting only stops the hammering.
   *  ⚠️ On THIS document: an edit lifts it (see the effect). Halting on the STATE instead meant
   *  a station that typed one bad coordinate could not save anything again — not the correction,
   *  not the fields on the other pages — without finding the «Erneut versuchen» link first. */
  | { kind: 'error'; message: string; reauth?: boolean; halted?: boolean; hint?: string }

export interface ConfigCtx {
  draft: DeploymentConfig | null
  loadError: string | null
  /** read the document again after `loadError` */
  reload: () => Promise<void>
  /** the session ran out: opens the unlock form over the page, then saves or reads again */
  unlock: () => void
  dirty: boolean
  save: SaveState
  /** Set a nested path on the draft (autosaves shortly after). */
  set: <const P extends ConfigPath>(path: P, val: ConfigValue<P>) => void
  /** Re-try the last failed autosave now. */
  retry: () => void
  /** REPLACE the draft with a fresh server projection — config import / history restore only.
   *  ⚠️ Discards unsaved edits, so it belongs behind the confirm those two flows already ask
   *  (ConfigBackup · replaceTitle, ConfigHistory · histRestoreLead). Anything the server
   *  changed on its own goes through `applyServerAssets`. */
  applyServerConfig: (cfg: DeploymentConfig) => void
  /** Fold the branding slots of a fresh server projection into the draft (logo upload/remove).
   *  ⚠️ NOT a re-seed: see the implementation. */
  applyServerAssets: (cfg: DeploymentConfig) => void
  /** Fold `roster.ranks` of a fresh server projection into the draft — a CSV import that
   *  adopted a new Dienstgrad wrote it server-side. ⚠️ NOT a re-seed either: see below. */
  applyServerRanks: (cfg: DeploymentConfig) => void
}

const Ctx = createContext<ConfigCtx | null>(null)

export function ConfigProvider({ children }: { children: ReactNode }) {
  const [draft, setDraft] = useState<DeploymentConfig | null>(null)
  // Last snapshot we know the server holds — the baseline for dirty + autosave.
  const [saved, setSaved] = useState<DeploymentConfig | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [unlocking, setUnlocking] = useState(false)
  const [save, setSave] = useState<SaveState>({ kind: 'idle' })
  const savingRef = useRef(false)
  //
  // Consecutive failed saves. Two is enough to tell a blip (a dropped connection, a redeploy
  // mid-PUT) from a document the server will keep refusing — and one retry is worth having,
  // because the first class is the common one.
  const failuresRef = useRef(0)
  /** The version of the document the SERVER holds, as last seen. Sent as `If-Match` on every
   *  save (backend · api/config · put_config) so a stale tab is refused rather than obeyed. */
  const versionRef = useRef<string | null>(null)
  /** The document of the last attempt, serialised. Re-sending it unchanged after a refusal is
   *  the hammering `halted` exists to stop; sending it once it has CHANGED is the whole point
   *  of an autosave (see the effect below). */
  const attemptedRef = useRef<string | null>(null)
  /** the last document sent without an answer: it may be on the server */
  const unheardRef = useRef<DeploymentConfig | null>(null)

  const reload = useCallback(() => apiGet<DeploymentConfig>('/api/config')
      .then((cfg) => {
        const safe = cfg && typeof cfg === 'object' ? cfg : {}
        // ⚠️ The admin session ran out between the unlock and this read: the server answered with
        // the public parts only. Editing that would show every other section empty, and its
        // first save would be refused anyway — so say what happened instead.
        if (safe.partial) { setLoadError(appConfig.copy.admin.autosave.sessionExpired); return }
        // The runtime config too (lib/deploymentConfig). The boot read it without a session, so
        // on a browser with no PIN login it holds the public parts only, and the views here read
        // ranks, modules and the basemap key from it.
        adoptSessionConfig(safe)
        versionRef.current = safe.version ?? null
        setLoadError(null)
        setDraft(safe)
        setSaved(safe)
      })
      .catch((e: unknown) => {
        setLoadError(apiErrorText(e, appConfig.copy.admin.autosave.loadFailed))
      }), [])
  useReadOnMount(reload)

  const dirty = useMemo(() => {
    if (!saved || !draft) return false
    return JSON.stringify(saved) !== JSON.stringify(draft)
  }, [saved, draft])
  useLeaveGuard(dirty)

  // Persist a specific draft snapshot. Dirty/baseline is tracked against `sent` itself
  // (not the server echo), so the indicator settles even if the projection normalises.
  const persist = useCallback(async (sent: DeploymentConfig, { force = false } = {}) => {
    savingRef.current = true
    // An edited document earns a fresh pair of attempts: the previous failures were a verdict
    // on the old one, and the field the server refused may be exactly the one just corrected.
    const json = JSON.stringify(sent)
    if (json !== attemptedRef.current) failuresRef.current = 0
    attemptedRef.current = json
    setSave({ kind: 'saving' })
    // integrations is env-derived / read-only; symbols (quickPick) was dropped from the
    // app. Strip both before the full-document PUT so neither is ever re-sent.
    const { integrations: _ignore, symbols: _dropSymbols, ...payload } =
      sent as DeploymentConfig & { symbols?: unknown }
    let echo: DeploymentConfig | undefined
    try {
      echo = await apiPut<DeploymentConfig>(
        // `?force=true` is the documented override for the refuse-to-empty guard, and it is set
        // ONLY by a hand that answered its question (see SaveState · empty-guard).
        force ? '/api/config?force=true' : '/api/config', payload,
        // omitted only on a document this tab has never read a version for — a fresh, unwritten
        // station, where there is nothing to conflict with
        versionRef.current ? { 'If-Match': versionRef.current } : undefined,
      )
    } catch (e: unknown) {
      savingRef.current = false
      if (e instanceof ApiError) {
        // ⚠️ FIRST, because the two 409s look alike and are opposites: this one says the stored
        // document is exactly the one this tab has, and the write would leave a populated
        // section empty. Read as «das Dokument hat sich bewegt» it told an operator to reload a
        // page that was never stale, over a refusal no reload can clear — while the autosave
        // stayed halted on an edit they had deliberately made. The section names come WITH the
        // refusal, because a confirm that cannot say what it is about to empty is not a decision
        // anybody can take.
        if (e.status === 409 && e.code === 'would_empty_sections') {
          const named = e.data?.emptiedSections
          const sections = (Array.isArray(named) ? named : []).filter((s): s is string => typeof s === 'string')
          setSave({ kind: 'empty-guard', sections: sections.map(rejectedFieldLabel), doc: sent })
          return
        }
        // ⚠️ 409 = the stored document moved on. Stop autosaving and SAY so — the old behaviour
        // (a full-document PUT that always won) is exactly how a tab left open all morning
        // reverted a station's Dienstgrade, Partnerorganisationen and Atemschutz-Doktrin in one
        // write. The draft is kept; re-reading the version lets «Übernehmen» land on top.
        // 428 = this PAGE predates the guard and sent no version at all (api/config · put_config).
        // Same treatment: stop autosaving and say so. «Übernehmen» works because the fresh read
        // below gives this tab the token it was missing — which is also why the message says
        // «neu laden» rather than «nochmals versuchen».
        if (e.status === 409 || e.status === 428) {
          setSave({ kind: 'conflict' })
          try {
            const fresh = await apiGet<DeploymentConfig>('/api/config')
            versionRef.current = fresh.version ?? null
            // the save before got no answer, and the server holds exactly this: it landed
            if (unheardRef.current && sameDocument(fresh, unheardRef.current)) {
              setSaved(unheardRef.current)
              setSave({ kind: 'ok' })
            }
          } catch { /* offline → «Übernehmen» will fail loudly, which is honest */ }
          return
        }
        if (e.status === 0) unheardRef.current = sent
        const reauth = e.status === 401 || e.status === 403
        // A 4xx is a verdict on the DOCUMENT, not a blip: re-sending the identical body cannot
        // produce a different answer, so it gives up at once rather than burning a second
        // attempt on it. (429 excepted — waiting is exactly what that one asks for.)
        const refused = e.status >= 400 && e.status < 500 && e.status !== 429
        // German for the field the server named, where it named one — `detail` is FastAPI's
        // own English prose («Input should be a valid list»), which is what a volunteer setting
        // up a station was shown (apiErrors · describeApiError).
        const said = describeApiError(e, appConfig.copy.admin.autosave.saveFailed)
        failuresRef.current += 1
        setSave({
          kind: 'error',
          message: reauth ? appConfig.copy.admin.autosave.sessionExpired : said.message,
          reauth,
          // a dead session cannot be retried into life, so that one gives up at once
          halted: reauth || refused || failuresRef.current >= MAX_AUTOSAVE_FAILURES,
          // the instruction, not just the diagnosis — at 3am the instruction is the point. A
          // refused field is the whole document's problem, so the hint says the rest is unsaved.
          hint: said.fields ? appConfig.copy.admin.autosave.rejectedHint : said.hint,
        })
      } else {
        failuresRef.current += 1
        setSave({
          kind: 'error',
          message: appConfig.copy.admin.autosave.saveFailed,
          halted: failuresRef.current >= MAX_AUTOSAVE_FAILURES,
        })
      }
      return
    }
    // Release the lock BEFORE the state updates, so the autosave effect re-runs (on the
    // new `saved`) and picks up any edits made while this save was in flight.
    savingRef.current = false
    versionRef.current = echo?.version ?? versionRef.current
    unheardRef.current = null
    // ⚠️ The branding slots come back from the SERVER, which owns them (api/config · _keep_assets):
    // they are written by the upload endpoints and by `admin_branding push`, never typed here, so
    // a draft loaded before a logo was installed carries stale nulls. Folding the echo's assets
    // into both sides keeps this tab showing the logo that actually exists — and keeps `saved`
    // equal to `draft`, so the dirty check still settles instead of re-saving forever.
    const assets = echo?.identity?.assets
    const merged = assets ? { ...sent, identity: { ...(sent.identity ?? {}), assets } } : sent
    setSaved(merged)
    if (merged !== sent) setDraft((d) => (d ? { ...d, identity: { ...(d.identity ?? {}), assets } } : d))
    failuresRef.current = 0
    setSave({ kind: 'ok' })
    // Best-effort: re-resolve the singleton + re-apply branding so title/accent update
    // live. A failure here must not flip the (already successful) save to an error.
    try {
      applyDeploymentBranding(await loadDeploymentConfig())
    } catch { /* branding refresh is non-critical */ }
  }, [])

  // Debounced autosave: fire AUTOSAVE_DELAY_MS after the last edit. A save already in
  // flight defers — its completion bumps `saved`, re-running this with any trailing edits.
  useEffect(() => {
    if (loadError || !draft || !saved) return
    // a refused save must not re-fire on its own — that would be the silent overwrite again,
    // one debounce later. It waits for «Übernehmen» (retry).
    if (save.kind === 'conflict') return
    // …and one waiting on an answer must not re-send either: the question is on screen, and a
    // second PUT would only collect the same refusal behind it.
    if (save.kind === 'empty-guard') return
    const json = JSON.stringify(draft)
    if (json === JSON.stringify(saved)) return
    // ⚠️ A refused document must not be re-sent UNCHANGED — that is the 700 ms hammering the
    // halt exists for. An EDIT, though, is new information: freezing on `halted` alone meant
    // that after a rejected map centre, everything typed afterwards — including the second
    // coordinate the operator could SEE on screen — never reached the server at all, and only
    // «Erneut versuchen» ever sent it. So the halt lasts exactly as long as the document does.
    if (save.kind === 'error' && save.halted && json === attemptedRef.current) return
    if (savingRef.current) return
    const t = setTimeout(() => { void persist(draft) }, AUTOSAVE_DELAY_MS)
    return () => clearTimeout(t)
  }, [draft, saved, loadError, persist, save])

  const set = <const P extends ConfigPath>(path: P, val: ConfigValue<P>) => {
    setDraft((d) => setPath(d ?? {}, path, val))
  }

  const retry = () => {
    if (!draft || savingRef.current) return
    failuresRef.current = 0 // a deliberate press earns the same two attempts again
    void persist(draft)
  }

  /** «Trotzdem leeren» — the SAME document again, this time saying so. */
  const confirmEmptyGuard = (doc: DeploymentConfig) => {
    if (savingRef.current) return
    failuresRef.current = 0
    void persist(doc, { force: true })
  }

  /** «Abbrechen» — take the edit back. ⚠️ Without the rollback the draft still holds the
   *  emptying change, so the next keystroke anywhere on the page re-arms the autosave and walks
   *  straight back into the same refusal, with the answer already given. */
  const cancelEmptyGuard = () => {
    setDraft(saved)
    setSave({ kind: 'idle' })
  }

  const applyServerConfig = (cfg: DeploymentConfig) => {
    const safe = cfg && typeof cfg === 'object' ? cfg : {}
    versionRef.current = safe.version ?? versionRef.current
    setDraft(safe)
    setSaved(safe)
    setSave({ kind: 'idle' })
    applyDeploymentBranding(safe)
  }

  /**
   * A logo upload changed ONE thing on the server: the branding slots. It answers with the whole
   * document anyway, and taking that answer as the new draft is how a setup session lost its
   * work — App-Name, Markenfarbe and Kommandant were typed but not yet saved, the upload
   * re-seeded the editor from the server's nulls, `saved` was re-seeded with the same nulls, and
   * the badge therefore went GREEN over three fields the server had never been told about. The
   * values even stayed legible on screen for a moment, because `identity` was re-rendered from a
   * document that no longer had them.
   *
   * So only what the server owns is folded in — `identity.assets` (api/config · _keep_assets) —
   * into BOTH sides: the draft keeps every local edit, `saved` keeps the stored assets, and the
   * autosave carries on with a draft that is still honestly dirty.
   */
  const applyServerAssets = (cfg: DeploymentConfig) => {
    const assets = cfg?.identity?.assets ?? null
    versionRef.current = cfg?.version ?? versionRef.current
    const fold = (c: DeploymentConfig | null) =>
      c ? { ...c, identity: { ...(c.identity ?? {}), assets } } : c
    setDraft(fold)
    setSaved(fold)
    // branding is re-applied from the DRAFT (the accent colour on screen), not from the server
    // document — which would flash the old colour back until the pending save lands
    applyDeploymentBranding(fold(draft) ?? cfg)
  }

  /**
   * The same problem as `applyServerAssets`, for the other section this app writes behind the
   * editor's back: a CSV import that adopts a Dienstgrad writes `roster.ranks` on the server
   * (backend · personnel.adopt_ranks), because on a station that has no list of its own that
   * import is the only place a rank list can come into existence at all.
   *
   * ⚠️ Leaving the draft alone would arm the clobber this whole guard exists for. The tab now
   * holds a document without those ranks AND an outdated version token: the next unrelated edit
   * on this page is refused with 409, and «Übernehmen» — which re-sends on top of the newer
   * document — would put the empty rank list back. So the ranks and the version are folded into
   * BOTH sides (draft keeps every local edit, `saved` stays the honest baseline).
   */
  const applyServerRanks = (cfg: DeploymentConfig) => {
    const ranks = cfg?.roster?.ranks
    if (!ranks) return
    versionRef.current = cfg?.version ?? versionRef.current
    const fold = (c: DeploymentConfig | null) =>
      c ? { ...c, roster: { ...(c.roster ?? {}), ranks } } : c
    setDraft(fold)
    setSaved(fold)
  }

  const value: ConfigCtx = {
    draft, loadError, reload, unlock: () => setUnlocking(true), dirty, save, set, retry, applyServerConfig, applyServerAssets, applyServerRanks,
  }
  const C = appConfig.copy.admin.autosave
  return (
    <Ctx.Provider value={value}>
      {children}
      {/* ⚠️ Rendered by the PROVIDER, not by the status chip: the chip is only mounted on the
          pages that autosave (AdminShell · AUTOSAVE_SECTIONS), and «Einrichtung › Abhaken»
          writes this document from Technik, which is not one of them. A question
          attached to a chip that is not on screen is a halted autosave nobody can unhalt.
          The Sheet is the same overlay «Sicherung › Konfiguration ersetzen» asks with — the
          other full-document write in Verwaltung. */}
      {unlocking && (
        <UnlockSheet onClose={() => setUnlocking(false)}
          onUnlocked={() => { setUnlocking(false); if (draft) retry(); else void reload() }} />
      )}
      {save.kind === 'empty-guard' && (
        <Sheet
          open
          onClose={cancelEmptyGuard}
          title={C.emptyTitle}
          fit
          modal
          footer={
            <>
              <button type="button" className="ip-btn" onClick={cancelEmptyGuard}>
                {appConfig.copy.admin.common2.cancel}
              </button>
              <button type="button" className="ip-btn ip-btn-danger" onClick={() => confirmEmptyGuard(save.doc)}>
                {C.emptyGo}
              </button>
            </>
          }
        >
          <p className="adm-card-cap">{C.emptyLead}</p>
          {/* One line per section, not a run-on sentence: each is its own thing to miss. */}
          <ul className="adm-import-errs">
            {save.sections.map((s) => <li key={s}>{s}</li>)}
          </ul>
          <p className="adm-hint">{C.emptyNote}</p>
        </Sheet>
      )}
    </Ctx.Provider>
  )
}

export function useConfig(): ConfigCtx {
  const v = useContext(Ctx)
  if (!v) throw new Error('useConfig must be used within ConfigProvider')
  return v
}

/** The document did not load: why, and the way to it – again, or the unlock form when the session ran out. */
export function ConfigNotLoaded() {
  const { loadError, reload, unlock } = useConfig()
  const C = appConfig.copy.admin.autosave
  const expired = loadError === C.sessionExpired
  return <EmptyState tone="err" message={loadError ?? C.loadFailed}
    action={expired ? <button type="button" className="btn adm-int-btn" onClick={unlock}>{C.unlock}</button> : <RetryButton onRetry={reload} />} />
}

/** Gate that shows a load/error state until the config draft is ready. */
export function ConfigGate({ children }: { children: ReactNode }) {
  const { draft, loadError } = useConfig()
  if (loadError) return <ConfigNotLoaded />
  if (!draft) return <EmptyState loading message={appConfig.copy.admin.common.configLoading} />
  return <>{children}</>
}

/** One indicator, shown once: attention stays at shell level across page changes; calm
 *  states remain next to the editable page. Default scope keeps standalone callers unchanged. */
export function ConfigAutosaveStatus({ scope = 'all' }: { scope?: 'all' | 'attention' | 'calm' }) {
  const { save, dirty, draft, retry, unlock } = useConfig()
  const C = appConfig.copy.admin.autosave
  // ⚠️ TWO words, not three: an edit that waits for its write and one that is being written are the
  // same news, and the pill holds the room of the longer word – every autosave changed its width
  // and re-wrapped the page's sentence beside it.
  const calm = (state: 'waiting' | 'busy' | 'ok') => (
    <span className={`adm-autosave ${state}`}>
      <span className="adm-autosave-dot" aria-hidden />
      <span data-holds={C.saving}>{state === 'busy' ? C.saving : C.saved}</span>
    </span>
  )
  // Beside a page title the pill's room is there from the start, for the same reason.
  if (!draft) return scope === 'calm' ? calm('waiting') : null
  const attention = save.kind === 'conflict' || save.kind === 'empty-guard' || (save.kind === 'error' && dirty)
  if (scope === 'attention' && !attention || scope === 'calm' && attention) return null
  // ⚠️ Its own state, ahead of `error`: nothing failed, and this page's edits are still here.
  // What it must do is STOP looking like a page that saves by itself, because the one thing
  // that must not happen next is this tab writing its hour-old document over the newer one.
  if (save.kind === 'conflict') {
    return (
      // ⚠️ The hint is RENDERED, not a `title=`. «Übernehmen schreibt die Änderungen dieser Seite
      // darüber» is the only warning that the button beside it is a clobber, and a tooltip needs a
      // pointer to hover with — on the tablet this app is built for there is none, so the one
      // sentence that makes the choice an informed one was unreachable exactly where the guard
      // matters most. Same shape as the error branch below, which already renders its hint.
      <span className="adm-autosave warn">
        <span className="adm-autosave-dot" aria-hidden />
        <span className="adm-autosave-msg">
          {C.conflict}
          <em className="adm-autosave-hint">{C.conflictHint}</em>
        </span>
        <button type="button" className="adm-autosave-retry" onClick={retry}>{C.conflictApply}</button>
      </span>
    )
  }
  // The question itself is the Sheet the provider renders; the chip only stops claiming this
  // page is saving, so a glance at it does not read «Wird gespeichert …» over a
  // write that is waiting for an answer.
  if (save.kind === 'empty-guard') {
    return (
      <span className="adm-autosave warn">
        <span className="adm-autosave-dot" aria-hidden />
        <span className="adm-autosave-msg">{C.emptyPending}</span>
      </span>
    )
  }
  // ⚠️ `dirty`, not just the kind: a refused edit that has been TAKEN BACK (the operator
  // cleared the value or typed the old one back) leaves the draft equal to the stored
  // document again. There is nothing left to fail on, and nothing left to retry — so the
  // banner has to stop saying otherwise, or the page reads as broken until it is reloaded.
  if (save.kind === 'error' && dirty) {
    return (
      <span className="adm-autosave err" title={save.hint ?? undefined}>
        <span className="adm-autosave-dot" aria-hidden />
        <span className="adm-autosave-msg">
          {save.message}
          {/* the INSTRUCTION, where the API sent one (lib/api · ApiError.hint). The message says
              what went wrong; the hint says what to do about it, and it was being thrown away. */}
          {save.hint && <em className="adm-autosave-hint">{save.hint}</em>}
        </span>
        {/* Only offered once the autosave has actually stopped. While it is still retrying by
            itself the button did nothing a wait would not, which is how it came to read as
            broken. A dead session cannot be retried into life: it gets the unlock form. */}
        {save.halted && (
          <button type="button" className="adm-autosave-retry" onClick={save.reauth ? unlock : retry}>{save.reauth ? C.unlock : C.retry}</button>
        )}
      </span>
    )
  }
  return calm(save.kind === 'saving' || dirty ? 'busy' : 'ok')
}
