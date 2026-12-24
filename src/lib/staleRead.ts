// Is the Einsatz on screen still the server's? A device whose WLAN routes nowhere reads nothing and
// kept «✓ Synchronisiert» – true for its own entries, silent about everybody else's. The live
// follow (useIncidentSync) reports every read of the Einsatz here; the Einsatz menu says «Lage vom
// 01:12 – Server antwortet nicht» while `shownFrom` has a time. Display only: nothing here decides
// what is asked, sent, stored or retried.

/** Reads must fail for this long, with no answer in between, before the menu says so. */
export const STALE_READ_MS = 30_000

/** Follows the reads of ONE Einsatz. Every call returns what the menu shows: when the Lage on
 *  screen last was the server's (epoch ms), or null while the reads get through. */
export function createStaleRead(openedFrom: number | null) {
  let answeredAt = openedFrom
  let failingSince: number | null = null
  let stale = false
  /** answers since the last failure. One answer among many failures moves the time and keeps the
   *  sign; the second in a row ends it. */
  let answers = 0
  const shownFrom = () => (stale ? answeredAt : null)
  const reached = () => {
    failingSince = null
    if (++answers > 1) stale = false
    return shownFrom()
  }
  return {
    /** the server answered, and the Lage on screen is its Lage */
    answered(now = Date.now()) {
      answeredAt = now
      return reached()
    },
    /** the server answered, but its Lage was not taken over (this device still has own edits to send) */
    reached,
    failed(now = Date.now()) {
      answers = 0
      failingSince ??= now
      if (now - failingSince >= STALE_READ_MS) stale = true
      return shownFrom()
    },
  }
}
