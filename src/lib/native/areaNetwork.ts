// Android bridge for network cost, notification settings and push token removal.
import { Capacitor, registerPlugin } from '@capacitor/core'

export const network = registerPlugin<{
  status(): Promise<{ unmetered: boolean }>
  notificationStatus(): Promise<{ enabled: boolean; hasChannels: boolean }>
  deletePushToken(): Promise<void>
  openNotificationSettings(): Promise<void>
}>('AreaNetwork')
type Connection = { type?: string; saveData?: boolean; metered?: boolean }
export async function canDownloadArea() {
  const connection = (navigator as Navigator & { connection?: Connection }).connection
  if (!navigator.onLine || connection?.saveData || connection?.metered || connection?.type === 'cellular') return false
  if (Capacitor.isPluginAvailable('AreaNetwork')) return (await network.status()).unmetered
  return connection?.metered === false
}
