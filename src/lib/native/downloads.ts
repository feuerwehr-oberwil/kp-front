// Native downloads share a private cache file. Keep it available for the receiving app to read.
import { Capacitor } from '@capacitor/core'
import { Directory, Filesystem } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'
import type { DownloadResult } from '../download'
import { newId } from '../ids'

/** Encode one chunk at a time to bound the size of each native bridge message. */
function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

export async function shareBlob(blob: Blob, filename: string): Promise<DownloadResult> {
  try {
    const name = filename.replace(/[/\\:]/g, '_').replace(/^\.+/, '') || 'Download'
    const file = { path: `downloads/${newId('d')}/${name}`, directory: Directory.Cache }
    const chunkSize = 512 * 1024
    const { uri } = await Filesystem.writeFile({ ...file, recursive: true, data: await base64(blob.slice(0, chunkSize)) })
    for (let offset = chunkSize; offset < blob.size; offset += chunkSize) {
      await Filesystem.appendFile({ ...file, data: await base64(blob.slice(offset, offset + chunkSize)) })
    }
    const { activityType } = await Share.share({ files: [uri] })
    // Android can resolve after the chooser stopped the activity, even without a chosen target.
    if (Capacitor.getPlatform() === 'android' && !activityType) return 'cancelled'
    return 'saved'
  } catch (error) {
    return error instanceof Error && error.message === 'Share canceled' ? 'cancelled' : 'failed'
  }
}

/** Use the link's suggested filename, then the server's attachment name, then its URL. */
export async function shareUrl(href: string, filename?: string): Promise<DownloadResult> {
  try {
    const res = await fetch(href)
    if (!res.ok) return 'failed'
    const disposition = res.headers.get('Content-Disposition') ?? ''
    const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1]
    const name = filename || (encoded && decodeURIComponent(encoded))
      || /filename="?([^";]+)/i.exec(disposition)?.[1] || new URL(href, location.href).pathname.split('/').pop() || 'Download'
    return await shareBlob(await res.blob(), name)
  } catch {
    return 'failed'
  }
}
