// «Letzte Änderungen»: settings, uploaded files and keys in one list (GET /api/admin/changes), each
// with who did it. An undo takes back that ONE change; the server refuses it once something newer
// changed the same thing, and the list then offers none.

import { useCallback, useState } from 'react'
import { apiGet, apiPost } from '../lib/api'
import type { components } from '../lib/api/schema'
import { useReadOnMount } from '../lib/firstReads'
import { fillTemplate } from '../lib/format'
import { appConfig } from './adminAppConfig'
import { apiErrorText, rejectedFieldLabel } from './apiErrors'
import { ConfirmButton, EmptyState, NotLoaded, fmtDateTime } from './ui'

type Change = components['schemas']['Change']
type Setting = components['schemas']['SettingChange']

/** How many changes the page shows, then on request, and how many settings one of them names. */
const SHOWN = 8
const ALL = 100
const NAMED = 3

function value(v: unknown): string {
  const C = appConfig.copy.admin.status
  if (v === null || v === undefined || v === '') return C.unset
  if (typeof v === 'boolean') return v ? appConfig.copy.admin.common.standardOn : appConfig.copy.admin.common.standardOff
  const text = typeof v === 'string' || typeof v === 'number' ? String(v) : JSON.stringify(v)
  return text.length > 40 ? `${text.slice(0, 39)}…` : text
}

/** A setting by the words of its form; one without a form by its section and its name in the file. */
function settingName(path: string): string {
  const A = appConfig.copy.admin
  const known: Record<string, string> = {
    'doctrine.contactIntervalMin': A.doctrine.contactInterval,
    'doctrine.contactGraceSec': A.doctrine.contactGrace,
    'doctrine.alarmBar': A.doctrine.alarmBar,
    'doctrine.alarmBarRueckzug': A.doctrine.alarmBarRueckzug,
    'doctrine.defaultFunkkanal': A.doctrine.defaultFunkkanal,
    'doctrine.defaultPressureBar': A.doctrine.defaultPressure,
    'doctrine.cylinderLiters': A.doctrine.cylinderLiters,
    'identity.assets': 'Logos',
  }
  if (known[path]) return known[path]
  const [section, ...rest] = path.split('.')
  const label = rejectedFieldLabel(path)
  return rest.length && label === rejectedFieldLabel(section) ? `${label} · ${rest.join('.')}` : label
}

/** One setting in words: «Fahrzeuge: + «MTF»», «Kontaktintervall: 5 → 4». */
function settingText(s: Setting): string {
  const C = appConfig.copy.admin.status
  const name = settingName(s.path)
  if (!s.added) return 'was' in s && s.path !== 'identity.assets' ? `${name}: ${value(s.was)} → ${value(s.now)}` : name
  const parts = [
    ...s.added.map((n) => `+ ${n}`),
    ...(s.removed ?? []).map((n) => `− ${n}`),
    ...(s.edited ?? []).map((n) => fillTemplate(C.edited, { name: n })),
  ]
  if (parts.length > NAMED) return `${name}: ${parts.slice(0, NAMED).join(', ')} ${fillTemplate(C.more, { n: parts.length - NAMED })}`
  return `${name}: ${parts.join(', ') || C.reordered}`
}

function title(change: Change): string {
  const C = appConfig.copy.admin.status
  const settings = change.settings ?? []
  if (change.kind === 'settings') {
    const texts = settings.slice(0, NAMED).map(settingText)
    const rest = settings.length - NAMED
    return [...texts, ...(rest > 0 ? [fillTemplate(C.more, { n: rest })] : [])].join(' · ')
  }
  const said: Record<string, string> = change.kind === 'file' ? C.fileActions : appConfig.copy.admin.zugaenge.audit.actions
  const picture = /^checklists:([^:]+):p(\d+)$/.exec(change.dataset ?? '')
  const name = picture ? fillTemplate(C.picture, { n: picture[2], name: picture[1] }) : change.title ?? change.dataset
  return `${name}: ${said[change.action ?? ''] ?? change.action}`
}

export function ChangeList({ onUndone }: { onUndone: () => Promise<void> }) {
  const C = appConfig.copy.admin.status
  const [changes, setChanges] = useState<Change[] | 'failed' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [limit, setLimit] = useState(SHOWN)
  const load = useCallback(() => apiGet<Change[]>(`/api/admin/changes?limit=${limit}`).then(setChanges, () => setChanges('failed')), [limit])
  useReadOnMount(load)

  const undo = async (change: Change) => {
    setBusy(true)
    setError(null)
    try {
      await apiPost(`/api/admin/changes/${change.id}/undo`)
      await onUndone()
    } catch (e) {
      setError(apiErrorText(e, C.undoFailed))
    }
    await load()
    setBusy(false)
  }

  if (!Array.isArray(changes)) return <NotLoaded failed={changes === 'failed'} onRetry={load} />
  if (!changes.length) return <EmptyState message={C.noChanges} />
  return (
    <div className="job-list">
      {error && <p className="adm-hint" role="alert">{error}</p>}
      {changes.map((c) => (
        <div className="job-row" key={c.id}>
          <div className="job-what">
            <b>{title(c)}</b>
            <p className="adm-card-cap">
              {fmtDateTime(c.at)} · {c.agent ? fillTemplate(C.byAgent, { name: c.by ?? '' }) : c.by ?? C.byAdmin}
            </p>
          </div>
          {c.undoable && (
            <ConfirmButton label={C.undo} confirmLabel={C.undo} question={C.undoAsk} disabled={busy} onConfirm={() => void undo(c)} />
          )}
        </div>
      ))}
      {limit === SHOWN && changes.length === SHOWN && (
        <button type="button" className="btn adm-int-btn" onClick={() => setLimit(ALL)}>{C.showMore}</button>
      )}
    </div>
  )
}
