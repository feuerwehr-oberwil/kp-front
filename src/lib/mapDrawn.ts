// The first map of this page stands complete. Work that only prepares or counts what the device holds waits
// for it (`await mapDrawn()`): at the start of a phone app it would run against the map's own tiles.

/** A page without a map (an open list, a plan), or a map whose tiles hang, holds nothing back for longer. */
const MAX_WAIT_MS = 6_000

let told: () => void
const drawn = new Promise<void>((resolve) => { told = resolve })

/** MapView, at its first complete frame. */
export const noteMapDrawn = () => told()

let first: Promise<void> | null = null
/** Resolves at that frame, or MAX_WAIT_MS after the first caller asked. */
export const mapDrawn = () => first ??= Promise.race([drawn, new Promise<void>((resolve) => { setTimeout(resolve, MAX_WAIT_MS) })])
