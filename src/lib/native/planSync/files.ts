// The native adapter streams each response to its own private cache file. The folder adapter publishes verified bytes.
import { Capacitor, registerPlugin } from '@capacitor/core'
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import { newId } from '../../ids'
import { linkSessionHeaders } from '../../linkMode'
import type { Plan } from './diff'

interface PlanFolder {
  root(): Promise<{ id: string | null }>
  prepare(): Promise<void>
  pick(): Promise<void>
  show(): Promise<void>
  size(options: { path: string }): Promise<{ bytes: number }>
  inventory(): Promise<{ paths: string[]; saf?: boolean }>
  digest(options: { path: string }): Promise<{ hex: string }>
  restore(options: { path: string }): Promise<void>
  transfer(options: { slot: string; resource: string; linkMode?: string }): Promise<{ version: string; digest: string }>
  install(options: { path: string; slot: string; preserveExisting?: boolean }): Promise<void>
  remove(options: { path: string; keepPath?: string }): Promise<void>
}
export const folder = registerPlugin<PlanFolder>('PlanFolder')
const cacheSlot = () => ({ directory: Directory.Cache, path: newId('kp-plan-') + '.tmp' })

/** Copy WebView cookies to the native iOS session after the manifest request. */
export async function prepareTransfers() {
  if (Capacitor.getPlatform() === 'ios') await folder.prepare()
}

export async function download(plan: Plan, preserveExisting = false) {
  const slot = cacheSlot()
  try {
    const url = new URL(plan.url, location.origin)
    const result = await folder.transfer({
      slot: slot.path, resource: url.pathname + url.search,
      linkMode: linkSessionHeaders()['X-Incident-Link'],
    })
    if (result.version !== String(plan.version)) throw new Error('version')
    if ((await Filesystem.stat(slot)).size !== plan.size_bytes) throw new Error('size')
    if (plan.sha256 && result.digest !== plan.sha256.toLowerCase()) throw new Error('digest')
    await folder.install({ path: plan.path, slot: slot.path, preserveExisting })
    return result.digest
  } finally {
    await Filesystem.deleteFile(slot).catch(() => {})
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
