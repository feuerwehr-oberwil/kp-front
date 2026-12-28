import { act, cleanup, render, waitFor } from '@testing-library/react'
import { expect, vi } from 'vitest'
import { Overlays } from '../lib/ui'

/** Unmount the page and empty the toast store: `afterEach(clearToasts)`. The store is module-level,
 *  so without this a pill – fading or standing – is on screen in the next test too. */
export async function clearToasts() {
  // A toast leaves in two phases (mark `.out`, remove .16s later). A fake clock flushes its own
  // exits; on real timers a running exit ends by itself.
  if (vi.isFakeTimers()) act(() => { vi.runAllTimers() })
  else await waitFor(() => expect(document.querySelector('.toast.out')).toBeNull())
  cleanup()
  // what still stands (a pill on a real clock, a held one): a host without toasts clears the
  // store (`muteToasts`), and a fake clock plays those exits
  vi.useFakeTimers({ shouldClearNativeTimers: true })
  render(<Overlays toasts={false} />)
  act(() => { vi.runAllTimers() })
  cleanup()
  vi.useRealTimers()
}
