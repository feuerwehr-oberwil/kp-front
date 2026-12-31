// «Agenten»: one key per tool that maintains this station (backend · auth/agent_keys). A key is shown
// once, when it is made; after that the list says who used it last, and can revoke it.

import { useCallback, useState } from 'react'
import { ShellLoader } from '../components/ShellLoader'
import { apiDelete, apiGet, apiPost } from '../lib/api'
import type { components } from '../lib/api/schema'
import { useReadOnMount } from '../lib/firstReads'
import { fillTemplate } from '../lib/format'
import { appConfig } from './adminAppConfig'
import { apiErrorText } from './apiErrors'
import { Card, ConfirmButton, CopyChip, NotLoaded, Select, fmtDateTime } from './ui'

type AgentKey = components['schemas']['AgentKeyOut']
type Scope = AgentKey['scope']

export function AgentKeys() {
  const C = appConfig.copy.admin.jobs.agents
  const [keys, setKeys] = useState<AgentKey[] | 'failed' | null>(null)
  const [name, setName] = useState('')
  const [scope, setScope] = useState<Scope>('read')
  const [created, setCreated] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => apiGet<AgentKey[]>('/api/admin/agent-keys').then(setKeys, () => setKeys('failed')), [])
  useReadOnMount(load)

  const [busy, setBusy] = useState(false)
  const run = async (act: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    setError(null)
    try { await act() } catch (e) { setError(apiErrorText(e, C.failed, { name: C.name })) }
    await load()
    setBusy(false)
  }
  const create = () => run(async () => {
    setCreated((await apiPost<components['schemas']['AgentKeyCreated']>('/api/admin/agent-keys', { name: name.trim(), scope })).key)
    setName('')
  })

  return (
    <Card title={C.title} caption={C.caption} tip={C.tip} onSubmit={(e) => { e.preventDefault(); if (name.trim()) void create() }}>
      {!Array.isArray(keys) ? <NotLoaded failed={keys === 'failed'} onRetry={load} /> : keys.map((k) => (
        <div className="job-row" key={k.id}>
          <div className="job-what">
            <b>{k.name}</b>
            <p className="adm-card-cap">
              {k.scope === 'change' ? C.scopeChange : C.scopeRead} · {k.last_used_at ? fillTemplate(C.lastUsed, { at: fmtDateTime(k.last_used_at) }) : C.neverUsed}
            </p>
          </div>
          <ConfirmButton label={C.revoke} question={fillTemplate(C.revokeAsk, { name: k.name })} danger disabled={busy}
            onConfirm={() => void run(() => apiDelete(`/api/admin/agent-keys/${k.id}`))} />
        </div>
      ))}
      {created && (
        <div className="job-created" role="status">
          <b>{C.createdTitle}</b>
          <p className="adm-card-cap">{C.createdBody}</p>
          <CopyChip value={created} />
        </div>
      )}
      <div className="job-new">
        <input className="adm-input" value={name} maxLength={80} placeholder={C.namePlaceholder} aria-label={C.name}
          onChange={(e) => setName(e.target.value)} />
        <Select value={scope} onChange={setScope} ariaLabel={C.scope}
          options={[{ value: 'read', label: C.scopeRead }, { value: 'change', label: C.scopeChange }]} />
        <button type="submit" className="btn adm-int-btn" disabled={busy || !name.trim()} aria-busy={busy || undefined}>{busy && <ShellLoader />}{C.create}</button>
      </div>
      {error && <p className="adm-hint" role="alert">{error}</p>}
    </Card>
  )
}
