// Android bridge for network cost, the phone's free space, notification settings and push token removal.
import { Capacitor, registerPlugin } from '@capacitor/core'

export const network = registerPlugin<{
  /** `free`: the phone's real free space in bytes */
  status(): Promise<{ unmetered: boolean; free?: number }>
  notificationStatus(): Promise<{ enabled: boolean; hasChannels: boolean }>
  /** Kept by the phone and done with the next network when there is none now; it rejects then. */
  deletePushToken(): Promise<void>
  /** `settled`: no deletion is still owed, so a new registration cannot be ended by a late one */
  settlePushToken(): Promise<{ settled: boolean }>
  openNotificationSettings(): Promise<void>
}>('AreaNetwork')
/** What the phone itself has free. Android's web view reports 10 GB as free on a full phone too. */
export async function deviceFree(): Promise<number | undefined> {
  if (!Capacitor.isPluginAvailable('AreaNetwork')) return undefined
  return (await network.status().catch(() => undefined))?.free
}
type Connection = { type?: string; saveData?: boolean; metered?: boolean }
export async function canDownloadArea() {
  const connection = (navigator as Navigator & { connection?: Connection }).connection
  if (!navigator.onLine || connection?.saveData || connection?.metered || connection?.type === 'cellular') return false
  if (Capacitor.isPluginAvailable('AreaNetwork')) return (await network.status()).unmetered
  return connection?.metered === false
}
