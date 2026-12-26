import { useState } from 'react'
import { appConfig } from '../config/appConfig'
import { getDeploymentConfig } from '../lib/deploymentConfig'
import { compareText } from '../lib/format'
import { Icon } from '../lib/icons'
import { toast } from '../lib/ui'
import { loadRoster } from '../lib/usePersonnel'
import { Button } from './Button'
import { ShellLoader } from './ShellLoader'

/** The empty Erfassungsblatt as a PDF, the way out on paper (Hilfe › Erfassung per QR). It prints the
 *  roster this device last held, so it works offline; without one the name lines stay blank. */
export function BlankSheetButton() {
  const cp = appConfig.copy.settings
  const [busy, setBusy] = useState(false)
  const download = async () => {
    setBusy(true)
    const names = await loadRoster().then((people) => people.filter((p) => p.active).map((p) => p.displayName).sort(compareText), () => [])
    try {
      const { downloadSheetPdf } = await import('../admin/capturePdf')
      const dc = getDeploymentConfig()
      downloadSheetPdf({
        stationName: dc.identity?.appName ?? 'KP Front',
        names,
        catalogue: dc.mittel?.catalogue ?? appConfig.mittel.catalogue,
        groups: dc.alarms?.groups ?? [],
        vehicles: dc.fleet?.vehicles ?? [],
        partnerOrgs: dc.report?.partnerOrgs ?? [],
      })
    } catch {
      toast(cp.blankSheetFailed, { icon: 'warn', tone: 'fail' })
    } finally { setBusy(false) }
  }
  return <Button icon={busy ? <ShellLoader /> : <Icon id="doc" />} disabled={busy} aria-busy={busy || undefined} onClick={() => void download()}>{cp.blankSheet}</Button>
}
