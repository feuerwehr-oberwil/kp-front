// «Alle Einstellungen» – the station's whole configuration as the file an agent edits
// (backend · station_file). Read-only: a setting that has a form is changed there, every other one
// through the station folder. It answers «what is set, and what could be».

import { useCallback, useState } from 'react'
import { apiGet } from '../lib/api'
import { useReadOnMount } from '../lib/firstReads'
import { SearchField } from '../components/SearchField'
import { appConfig } from './adminAppConfig'
import { matchingLines } from './matchingLines'
import { Card, EmptyState, NotLoaded } from './ui'
import './settingsFile.css'

export function SettingsFileView() {
  const C = appConfig.copy.admin.settingsFile
  const D = appConfig.copy.admin.docs
  const [text, setText] = useState<string | 'failed' | null>(null)
  const [query, setQuery] = useState('')
  const load = useCallback(() => apiGet<{ text: string }>('/api/config/station-file').then((r) => setText(r.text), () => setText('failed')), [])
  useReadOnMount(load)

  if (text === null || text === 'failed') return <Card><NotLoaded failed={text === 'failed'} onRetry={load} /></Card>
  const lines = matchingLines(text, query)
  return (
    <Card caption={C.caption}>
      <div className="sf-head">
        <SearchField value={query} onChange={setQuery} placeholder={C.search} />
        <a className="btn adm-int-btn" download="station.yaml" href={`data:text/yaml;charset=utf-8,${encodeURIComponent(text)}`}>{C.download}</a>
        <a className="adm-link" href={`${D.repo}${D.stationFolder}`} target="_blank" rel="noreferrer">{C.docs}</a>
      </div>
      {lines.length ? (
        <pre className="sf-text">{lines.map((line, i) => (
          <span key={i} className={/^\s*#/.test(line) ? 'sf-dim' : undefined}>{line}{'\n'}</span>
        ))}</pre>
      ) : <EmptyState message={C.nothing} />}
    </Card>
  )
}
