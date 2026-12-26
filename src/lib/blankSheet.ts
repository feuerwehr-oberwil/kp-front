import { appConfig } from '../config/appConfig'
import { getDeploymentConfig } from './deploymentConfig'
import { compareText } from './format'
import { toast } from './ui'
import { loadRoster } from './usePersonnel'

/** Download the empty Erfassungsblatt, the way out on paper (the Rapport's PDF ▾ menu). It prints the
 *  roster this device last held, so it works offline; without one the name lines stay blank. */
export async function downloadBlankSheet(): Promise<void> {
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
    toast(appConfig.copy.report.pdfFailed, { icon: 'warn', tone: 'fail' })
  }
}
