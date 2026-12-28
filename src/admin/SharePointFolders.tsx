// The folders SharePoint delivers from: one site, and a folder per kind of data. Empty = that kind
// does not come from SharePoint. What this form does not show (a drive id, a library's name, the
// folders to skip) stays as it is stored – station.yaml edits those.

import { useState } from 'react'
import type { DeploymentSharePointSource } from '../lib/deploymentConfig'
import { appConfig } from './adminAppConfig'
import { SettingRow, SettingsSheet } from './ui'

const AREAS = ['plans', 'geodata', 'checklists', 'workbook'] as const
type Area = (typeof AREAS)[number]

export function SharePointFolders({ sources, onChange }: {
  sources: DeploymentSharePointSource[]
  onChange: (next: DeploymentSharePointSource[]) => void
}) {
  const C = appConfig.copy.admin.jobs.plans
  const names = appConfig.copy.admin.system.spAreas
  const [site, setSite] = useState(() => sources.find((s) => s.siteUrl)?.siteUrl ?? '')

  const writeSite = (next: string) => {
    setSite(next)
    if (sources.length) onChange(sources.map((s) => ({ ...s, siteUrl: next.trim() || null })))
  }
  const writeFolder = (area: Area, path: string) => {
    const old = sources.find((s) => s.area === area)
    const rest = sources.filter((s) => s.area !== area)
    if (!path.trim()) return onChange(rest)
    const next = { ...(old ?? { area, siteUrl: site.trim() || null }), path }
    onChange(AREAS.flatMap((a) => (a === area ? next : rest.find((s) => s.area === a)) ?? []))
  }

  return (
    <SettingsSheet title={C.folders} caption={C.foldersHint}>
      <SettingRow label={C.site} span>
        <input className="adm-input" type="url" value={site} placeholder={C.sitePlaceholder}
          onChange={(e) => writeSite(e.target.value)} />
      </SettingRow>
      {AREAS.map((area) => (
        <SettingRow key={area} label={names[area] ?? area} span>
          <input className="adm-input" value={sources.find((s) => s.area === area)?.path ?? ''} disabled={!site.trim()}
            placeholder={C.folderPlaceholder} onChange={(e) => writeFolder(area, e.target.value)} />
        </SettingRow>
      ))}
    </SettingsSheet>
  )
}
