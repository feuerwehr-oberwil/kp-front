// Leute › Telefone (docs/crew.md · «For the operator»): whose phone rings, who still needs an
// invitation, what to do with a lost phone, and the files the module reads from the station.
// ⚠️ An invitation signs its reader in. It stands here until the page closes, and in no log.
import { Fragment, useCallback, useState } from 'react'
import { SearchField } from '../components/SearchField'
import { apiDelete, apiGet, apiPost, apiPut } from '../lib/api'
import type { In, Out } from '../lib/api/wire'
import { fillTemplate } from '../lib/format'
import { newId } from '../lib/ids'
import { matchesAnyQuery, searchQuery } from '../lib/search'
import { useFetched } from '../lib/useFetched'
import { useResumingPoll } from '../lib/useResumingPoll'
import { phoneWord } from '../crew/ring'
import { appConfig } from './adminAppConfig'
import { apiErrorText } from './apiErrors'
import { ActionMenu, Card, ConfirmButton, ConfirmPrompt, CopyChip, EmptyState, fmtDate, fmtRelTime, RetryButton, StatusBadge } from './ui'
import { useCellLabels } from './useCellLabels'
import './crew.css'

type Member = Out<'MemberOut'>
type Invite = Out<'InviteOut'>
/** A phone checks in or loses its push token while the list is open. */
const FRESH = { pollMs: 60_000, resumeGapMs: 1_000 }
const copy = () => appConfig.copy.admin.crewPhones

export function CrewView() {
  const members = useFetched(() => apiGet<Member[]>('/api/crew/members'))
  const groups = useFetched(() => apiGet<Out<'TargetGroup'>[]>('/api/crew/dispatch/groups'))
  const { reload } = members
  useResumingPoll(!!members.data, useCallback(async () => { if (document.visibilityState === 'visible') await reload() }, [reload]), FRESH)
  const [invites, setInvites] = useState<Invite[]>([])
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  /** the way to end phones that waits for its second step; `device` null = every phone */
  const [ending, setEnding] = useState<{ person: string; device: string | null } | null>(null)
  /** ⚠️ One id per click, kept until the station answered: the same click again after a lost answer
   *  must not send a second mail. */
  const [operation, setOperation] = useState<{ key: string; id: string } | null>(null)
  const tableRef = useCellLabels()
  const C = copy()

  const run = async (act: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try { await act(); await members.reload() } catch (e) { setError(apiErrorText(e)) } finally { setBusy(false) }
  }
  const invite = (target: Pick<In<'InviteIn'>, 'person_id' | 'all_without_phone' | 'replaces'>) => run(async () => {
    const key = JSON.stringify(target)
    const id = operation?.key === key ? operation.id : newId('incident')
    setOperation({ key, id })
    const made = await apiPost<Invite[]>('/api/crew/invites', { ...target, operation_id: id })
    setOperation(null)
    setInvites((old) => [...made, ...old.filter((o) => !made.some((m) => m.person_id === o.person_id))])
  })

  const all = members.data ?? []
  const without = all.filter((m) => !m.devices.length)
  const q = searchQuery(query)
  const shown = all.filter((m) => !q || matchesAnyQuery(q, m.name))
  const groupName = (key: string) => groups.data?.find((g) => g.key === key)?.name ?? key

  return (
    <div className="adm-editor">
      {invites.length > 0 && (
        <Card title={C.invites} caption={C.invitesCaption}>
          <ul className="adm-crew-invites">
            {invites.map((i) => <InviteRow key={i.person_id} invite={i} open={invites.length === 1} busy={busy} onNew={() => void invite({ person_id: i.person_id, replaces: i.invite_id })} />)}
          </ul>
        </Card>
      )}
      <Card
        caption={members.data ? fillTemplate(C.summary, { ready: all.filter((m) => ['ready', 'withSound'].includes(phoneWord(m))).length, total: all.length }) : undefined}
        action={without.length > 0 && (
          <ConfirmButton label={fillTemplate(C.inviteAll, { n: without.length })} confirmLabel={C.invite} question={C.inviteAllAsk} disabled={busy} onConfirm={() => void invite({ all_without_phone: true })} />
        )}
      >
        <div className="adm-toolbar"><SearchField className="adm-person-search" value={query} onChange={setQuery} placeholder={C.search} aria-label={C.search} /></div>
        {error && <div className="adm-state adm-state-err" role="alert">{error}</div>}
        {!members.data && (members.failed
          ? <EmptyState tone="err" message={appConfig.copy.admin.common.loadFailed} action={<RetryButton onRetry={members.reload} />} />
          : <EmptyState loading message={C.loading} />)}
        {members.data && !shown.length && <EmptyState message={C.none} />}
        {shown.length > 0 && (
          <div className="adm-table-wrap">
            <table ref={tableRef} className="adm-table">
              <thead><tr><th>{C.colName}</th><th>{C.colPhone}</th><th>{C.colContact}</th><th>{C.colRings}</th><th /></tr></thead>
              <tbody>
                {shown.map((m) => {
                  const asked = ending?.person === m.person_id ? ending : null
                  return (
                    <Fragment key={m.person_id}>
                      <tr>
                        <td><strong>{m.name}</strong>{m.groups.length > 0 && <small className="adm-crew-groups">{m.groups.map(groupName).join(' · ')}</small>}</td>
                        <td className="adm-c-side adm-crew-state"><PhoneState member={m} /></td>
                        <td>{m.last_contact_at ? fmtRelTime(m.last_contact_at) : '–'}</td>
                        <td>
                          <input className="adm-set-check" type="checkbox" aria-label={fillTemplate(C.ringsFor, { name: m.name })} checked={m.rings} disabled={busy}
                            onChange={(e) => { const rings = e.target.checked; void run(() => apiPut(`/api/crew/members/${m.person_id}`, { rings } satisfies In<'MemberIn'>)) }} />
                        </td>
                        <td className="adm-members-actions-col adm-c-act">
                          <ActionMenu ariaLabel={fillTemplate(C.actionsFor, { name: m.name })} disabled={busy} actions={[
                            { label: C.invite, onClick: () => void invite({ person_id: m.person_id }) },
                            ...m.devices.map((d) => ({ label: fillTemplate(C.endOne, { phone: phoneName(d) }), danger: true, onClick: () => setEnding({ person: m.person_id, device: d.id }) })),
                            ...(m.devices.length > 1 ? [{ label: C.endAll, danger: true, onClick: () => setEnding({ person: m.person_id, device: null }) }] : []),
                          ]} />
                        </td>
                      </tr>
                      {asked && (
                        <tr className="adm-members-askrow">
                          <td colSpan={5}>
                            <ConfirmPrompt danger question={fillTemplate(asked.device ? C.endOneAsk : C.endAllAsk, { name: m.name })} confirmLabel={C.end} onCancel={() => setEnding(null)}
                              onConfirm={() => { setEnding(null); void run(() => apiDelete(`/api/crew/members/${m.person_id}/phones${asked.device ? `/${encodeURIComponent(asked.device)}` : ''}`)) }} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <StationFiles />
    </div>
  )
}

const phoneName = (d: Member['devices'][number]) => `${{ android: 'Android', ios: 'iPhone', web: 'Browser' }[d.platform]}, ${fmtRelTime(d.last_seen_at)}`

const TONE = { off: 'off', muted: 'off', ready: 'on', withSound: 'warn', unchecked: 'warn', silent: 'err', invited: 'warn', noPhone: 'off' } as const

function PhoneState({ member: m }: { member: Member }) {
  const word = phoneWord(m)
  return <StatusBadge tone={TONE[word]} label="" state={fillTemplate(copy()[word], { date: m.invite_open_until ? fmtDate(m.invite_open_until) : '' })} />
}

function InviteRow({ invite: i, open, busy, onNew }: { invite: Invite; open: boolean; busy: boolean; onNew: () => void }) {
  const [qrOpen, setQrOpen] = useState(false)
  const C = copy()
  const said = i.state === 'used' ? C.used : i.state === 'ended' ? C.ended : i.mail ? C.mail[i.mail] : ''
  return (
    <li className="adm-crew-invite">
      <div className="adm-crew-invite-head">
        <strong>{i.name}</strong>
        <span className={i.mail === 'not_sent' ? 'adm-crew-warn' : undefined}>{said}</span>
      </div>
      {i.url && (
        <>
          <CopyChip value={i.url} />
          <div className="adm-crew-invite-acts">
            {!open && <button type="button" className="btn adm-int-btn" onClick={() => setQrOpen(!qrOpen)}>{C.qr}</button>}
            <ConfirmButton label={C.newLink} question={C.newLinkAsk} disabled={busy} onConfirm={onNew} />
          </div>
          {(open || qrOpen) && <QrCode key={i.url} url={i.url} />}
        </>
      )}
    </li>
  )
}

function QrCode({ url }: { url: string }) {
  const { data } = useFetched(async () => (await import('qrcode')).toDataURL(url, { width: 480, margin: 2 }))
  return data ? <img className="adm-crew-qr" src={data} alt={copy().qr} width="240" height="240" /> : null
}

/** What the module read from the station's files: groups, addresses, Termine. */
function StationFiles() {
  const sync = useFetched(() => apiGet<Out<'SyncOut'>>('/api/crew/sync'))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const C = copy()
  const files = Object.entries(sync.data?.files ?? {}) as [string, { state: string; reason?: string; count?: number; sha256?: string; released?: string }][]
  const read = async (body: In<'SyncIn'> = {}) => {
    setBusy(true)
    setError('')
    try { sync.set(await apiPost('/api/crew/sync', body)) } catch (e) { setError(apiErrorText(e)) } finally { setBusy(false) }
  }
  const words = (state: string) => (state in C.fileState ? C.fileState[state as keyof typeof C.fileState] : state)
  return (
    <Card title={C.files} caption={sync.data ? fillTemplate(C.filesRead, { when: fmtRelTime(sync.data.last_success) }) : undefined}
      action={<button type="button" className="btn adm-int-btn" disabled={busy} onClick={() => void read()}>{C.readNow}</button>}>
      {error && <div className="adm-state adm-state-err" role="alert">{error}</div>}
      {!files.length && <EmptyState message={sync.data?.last_error ?? C.filesNone} />}
      {files.map(([kind, f]) => (
        <div key={kind} className="adm-crew-file">
          <strong>{kind in C.fileKind ? C.fileKind[kind as keyof typeof C.fileKind] : kind}</strong>
          <StatusBadge tone={f.state === 'held' ? 'warn' : f.state === 'refused' ? 'err' : f.state === 'not_listed' ? 'off' : 'on'} label="" state={words(f.state)} />
          {f.reason && <small>{f.reason}</small>}
          {f.released && <small>{C.released}: {f.released}</small>}
          {!!sync.data?.roster[kind]?.changed && <small className="adm-crew-warn">{fillTemplate(C.rosterChanged, { n: sync.data.roster[kind].changed })}</small>}
          {f.state === 'held' && f.sha256 && <ConfirmButton label={C.force} question={C.forceAsk} disabled={busy} onConfirm={() => void read({ release: { kind, sha256: f.sha256 ?? '' } })} />}
        </div>
      ))}
    </Card>
  )
}
