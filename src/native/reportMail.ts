// «Inhalt melden» in the app menu: both stores want a way to report what somebody else wrote.
import { appConfig } from '../config/appConfig'
import { stationCopy as C } from '../config/copy/de/station'
import { appOrigin } from '../lib/appOrigin'
import { mailtoUrl } from '../lib/feedbackReport'
import { fillTemplate } from '../lib/format'
import { toast } from '../lib/ui'

/** Opens a prefilled mail: nothing leaves the app by itself, and the person sees who gets it.
 *  A phone without a mail app opens nothing and says nothing, so the address also stands in the app. */
export function reportContent(): void {
  const { mailto } = appConfig.feedback
  toast(fillTemplate(C.reportTo, { mail: mailto }), { icon: 'info', duration: 15_000 })
  location.href = mailtoUrl(mailto, fillTemplate(C.reportSubject, { host: new URL(appOrigin()).host }), C.reportBody)
}
