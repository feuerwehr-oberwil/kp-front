// Native File Transfer streams to one private cache slot. The folder adapter publishes verified bytes.
import { Capacitor, registerPlugin } from '@capacitor/core'
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import { FileTransfer } from '@capacitor/file-transfer'
import { linkSessionHeaders } from '../../linkMode'
import type { Plan } from './diff'

interface PlanFolder {
  root(): Promise<{ id: string | null }>
  prepare(): Promise<void>
  pick(): Promise<void>
  show(): Promise<void>
  size(options: { path: string }): Promise<{ bytes: number }>
  install(options: { path: string }): Promise<void>
  remove(options: { path: string; keepPath?: string }): Promise<void>
}
export const folder = registerPlugin<PlanFolder>('PlanFolder')
const slot = { directory: Directory.Cache, path: 'kp-plan-copy.tmp' }

/** File Transfer uses URLSession. On cold launch the WebView may already hold a valid login. */
export async function prepareTransfers() {
  if (Capacitor.getPlatform() === 'ios') await folder.prepare()
}

export async function download(plan: Plan) {
  const { uri } = await Filesystem.getUri(slot)
  try {
    await FileTransfer.downloadFile({
      url: new URL(plan.url, location.origin).href, path: uri, headers: linkSessionHeaders(), disableRedirects: true,
    })
    if ((await Filesystem.stat(slot)).size !== plan.size_bytes) throw new Error('size')
    if (plan.sha256 && plan.size_bytes <= 4 * 1024 * 1024) {
      const { data } = await Filesystem.readFile(slot)
      if (typeof data !== 'string') throw new Error('read')
      const bytes = Uint8Array.from(atob(data), ch => ch.charCodeAt(0))
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
      if (Array.from(digest, n => n.toString(16).padStart(2, '0')).join('') !== plan.sha256.toLowerCase()) throw new Error('digest')
    }
    await folder.install({ path: plan.path })
  } finally {
    await Filesystem.deleteFile(slot).catch(() => {})
  }
}

export async function writeStamp(path: string, data: string) {
  try {
    await Filesystem.writeFile({ ...slot, data, encoding: Encoding.UTF8 })
    await folder.install({ path })
  } finally {
    await Filesystem.deleteFile(slot).catch(() => {})
  }
}
