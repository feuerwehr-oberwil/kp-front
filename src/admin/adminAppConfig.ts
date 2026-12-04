// The admin's view of `appConfig`: the same config, but `copy` also carries the admin texts
// (`copy.admin.*`, config/copy/admin.ts). A file in src/admin that reads `copy.admin` imports
// `appConfig` from here; everything else keeps `config/appConfig`, so the admin texts stay out
// of the field app. ⚠️ A module the field app imports (configGuards) must not import this one.

import { appConfig as fieldConfig } from '../config/appConfig'
import { getAdminCopy, type AdminCatalogue } from '../config/copy/admin'

export const appConfig = {
  ...fieldConfig,
  get copy(): AdminCatalogue { return getAdminCopy() },
}
