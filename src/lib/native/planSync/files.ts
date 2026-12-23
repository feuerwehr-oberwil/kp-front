// The native adapter streams each response to its own private cache file. The folder adapter publishes verified bytes.
import { Capacitor, registerPlugin } from '@capacitor/core'
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import { newId } from '../../ids'
import { linkSessionHeaders } from '../../linkMode'
import type { Installed, Plan } from './diff'

interface PlanFolder {
  root(): Promise<{ id: string | null }>
  prepare(): Promise<void>
  pick(): Promise<void>
  show(): Promise<void>
  size(options: { path: string }): Promise<{ bytes: number }>
  inventory(): Promise<{ paths: string[]; saf?: boolean }>
  digest(options: { path: string }): Promise<{ hex: string }>
  restore(options: { path: string }): Promise<void>
  snapshot(options: { path: string; slot: string }): Promise<void>
  /** `size`: a longer answer is not this plan (Android) */
  transfer(options: { slot: string; resource: string; size: number; linkMode?: string }): Promise<{ version: string; digest: string }>
  install(options: { path: string; slot: string; preserveExisting?: boolean }): Promise<void>
  remove(options: { path: string; keepPath?: string }): Promise<void>
}
export const folder = registerPlugin<PlanFolder>('PlanFolder')
const cacheSlot = () => ({ directory: Directory.Cache, path: newId('kp-plan-') + '.tmp' })

/** Copy WebView cookies to the native iOS session after the manifest request. */
export async function prepareTransfers() {
  if (Capacitor.getPlatform() === 'ios') await folder.prepare()
}

export async function download(plan: Plan, preserveExisting = false, received?: (bytes: number) => void) {
  const slot = cacheSlot()
  try {
    const url = new URL(plan.url, location.origin)
    const result = await folder.transfer({
      slot: slot.path, resource: url.pathname + url.search, size: plan.size_bytes,
      linkMode: linkSessionHeaders()['X-Incident-Link'],
    })
    const { size } = await Filesystem.stat(slot)
    received?.(size)
    if (result.version !== String(plan.version)) throw new Error('version')
    if (size !== plan.size_bytes) throw new Error('size')
    if (plan.sha256 && result.digest !== plan.sha256.toLowerCase()) throw new Error('digest')
    await folder.install({ path: plan.path, slot: slot.path, preserveExisting })
    return result.digest
  } finally {
    await Filesystem.deleteFile(slot).catch(() => {})
  }
}

/** Read a stable PDF in bounded bridge messages, including in a remote-origin WebView. */
export async function readInstalled(plan: Installed) {
  const slot = Capacitor.getPlatform() === 'android' ? cacheSlot() : null
  const source = slot ?? { directory: Directory.Documents, path: 'Einsatzpläne/' + plan.path }
  try {
    if (slot) await folder.snapshot({ path: plan.path, slot: slot.path })
    if ((await Filesystem.stat(source)).size !== plan.size_bytes) throw new Error('size')
    const bytes = new Uint8Array(plan.size_bytes)
    const chunk = 512 * 1024
    for (let offset = 0; offset < bytes.length; offset += chunk) {
      const length = Math.min(chunk, bytes.length - offset)
      const { data } = await Filesystem.readFile({ ...source, offset, length })
      if (typeof data !== 'string') throw new Error('encoding')
      const binary = atob(data)
      if (binary.length !== length) throw new Error('short read')
      for (let i = 0; i < length; i++) bytes[offset + i] = binary.charCodeAt(i)
    }
    if (plan.digest) {
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
      if (Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') !== plan.digest) throw new Error('digest')
    }
    return bytes
  } finally {
    if (slot) await Filesystem.deleteFile(slot).catch(() => {})
  }
}

export async function writeStamp(path: string, data: string) {
  const slot = cacheSlot()
  try {
    await Filesystem.writeFile({ ...slot, data, encoding: Encoding.UTF8 })
    await folder.install({ path, slot: slot.path })
  } finally {
    await Filesystem.deleteFile(slot).catch(() => {})
  }
}
