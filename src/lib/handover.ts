// «Übergabe Einsatzort» (24.12.2026, docs/rapport.md · Übergabe Einsatzort): the handover of the
// site to its receiver, as the papers say it. The four values are flat keys of the Rapport data
// (lib/workspace · ReportMeta); the form is components/ReportHandover.

import { formatDateTime } from './report'
import type { ReportMeta } from './workspace'

/** The handover as it prints – the receiver, their phone, the time as the paper writes it, the one
 *  text. Read by the Rapport's payload (lib/reportPdfDirect), where it stands above the
 *  signatures. An absent value stays absent: an Einsatz without a handover sends none of the keys,
 *  so its signed part hashes as it did before the handover existed. */
export function handoverPrinted(meta: ReportMeta) {
  return {
    uebergabeAn: meta.uebergabeAn,
    uebergabeTelefon: meta.uebergabeTelefon,
    uebergabeAt: meta.uebergabeAt ? formatDateTime(meta.uebergabeAt) : undefined,
    uebergabeZustand: meta.uebergabeZustand,
  }
}
