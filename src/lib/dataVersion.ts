import { getDeploymentConfig } from './deploymentConfig'

/** May this device write data that arrived with workspace version `since`
 *  (backend/app/data/workspace_manifest.json)? A function that writes such data is hidden until the
 *  answer is yes: a phone app from before `since` turns read-only on an Einsatz that holds it. The
 *  server says yes for all devices at once, when both stores have the apps that know it
 *  (docs/native-release.md · «A new kind of data»). Without an answer: no. */
export const dataOn = (since: number) => (getDeploymentConfig().dataVersion ?? 0) >= since
