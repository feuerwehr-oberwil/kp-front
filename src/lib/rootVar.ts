/**
 * A width published on <html> as a custom property, for neighbours that offset themselves off it
 * with calc() (lib/useRail · `--rail-w` / `--vrail-w`, ToolRail · `--view-bar-w`).
 *
 * ⚠️ A changed inherited property on <html> restyles every element of the page, and the next layout
 * read pays for it on the spot. A surface switch unmounts one rail and mounts its twin with the SAME
 * width: removed, measured, set again and measured again, it restyled the page twice more per switch
 * (tablet, 25.12.2026, CPU ÷4: 526 elements ~50 ms on the Karte, 671 ~70 ms on the Gebäude).
 * So a width that is known without measuring is claimed in a `useInsertionEffect`, which runs with
 * the commit's DOM changes and before anything measures: `useInsertionEffect(() => claimRootVar(…),
 * […])`. A value that changes with a Meldung or an armed tool does not belong on <html> at all – see
 * lib/laneVars.
 */
type RootVar = `--${string}`

/** who claimed each property last: a rail that goes in the commit its twin comes in may run its
 *  release AFTER the twin's claim, and must not take the twin's width with it */
const owners = new Map<RootVar, object>()

/** Write the property, if it says something else. */
export function setRootVar(name: RootVar, value: string): void {
  const { style } = document.documentElement
  if (style.getPropertyValue(name) !== value) style.setProperty(name, value)
}

/** Write the property and own it. The returned release takes it off <html> – unless another claim
 *  came after this one. */
export function claimRootVar(name: RootVar, value: string): () => void {
  const me = {}
  owners.set(name, me)
  setRootVar(name, value)
  return () => {
    if (owners.get(name) !== me) return
    owners.delete(name)
    document.documentElement.style.removeProperty(name)
  }
}
