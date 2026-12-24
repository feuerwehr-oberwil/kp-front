// «Inhalt melden» in the app menu: both stores want a way to report what somebody else wrote.
import { appConfig } from '../config/appConfig'
import { stationCopy as C } from '../config/copy/de/station'
import { appOrigin } from '../lib/appOrigin'
import { mailtoUrl } from '../lib/feedbackReport'
import { fillTemplate } from '../lib/format'

/** A prefilled mail: nothing leaves the app by itself, and the person sees who gets it. */
export const reportHref = () =>
  mailtoUrl(appConfig.feedback.mailto, fillTemplate(C.reportSubject, { host: new URL(appOrigin()).host }), C.reportBody)
