import { useEffect, useEffectEvent } from 'react'
import { useAutoTheme } from '../lib/useAutoTheme'
import { Wall } from './Wall'
import { useWall } from './useWall'

/**
 * The Stations-Terminal while no Einsatz is open (link/StandingApp): the wall monitor's screen, in the
 * device's own theme. `onAlarm` runs when an alarm comes in, so the page asks for the Einsatz at once.
 * Until there is one – an alarm can wait to be opened – the alarm itself is on the screen.
 */
export default function TerminalScreen({ onAlarm }: { onAlarm: () => void }) {
  const wall = useWall()
  useAutoTheme(null)
  const alarmed = useEffectEvent(onAlarm)
  useEffect(() => { if (!wall.quiet) alarmed() }, [wall.quiet])
  return <Wall {...wall} terminal />
}
