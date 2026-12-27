import { splitAlarms } from '../lib/monitor'
import { useUnattendedUpdates } from '../lib/unattended'
import { useMonitor } from '../lib/useMonitor'

/** The state behind `Wall`. While no alarm is on it (`quiet`), a new build is installed. */
export function useWall() {
  const monitor = useMonitor()
  const { shown, open } = splitAlarms(monitor.data?.alarms ?? [], monitor.now)
  const quiet = shown.length === 0
  useUnattendedUpdates(quiet)
  return { ...monitor, shown, open, quiet }
}
