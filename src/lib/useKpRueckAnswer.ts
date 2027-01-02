import { useState } from 'react'
import { appConfig } from '../config/appConfig'
import { toast } from './ui'

/** One tap on a value of KP Rück at a time; a refused one says so, and the new state is on screen. */
export function useKpRueckAnswer(onAnswer: (take: boolean) => Promise<void>) {
  const [busy, setBusy] = useState(false)
  const answer = async (take: boolean) => {
    setBusy(true)
    try {
      await onAnswer(take)
    } catch {
      toast(appConfig.copy.kpRueck.failed, { icon: 'warn', tone: 'fail' })
    } finally {
      setBusy(false)
    }
  }
  return { busy, answer }
}
