// Whether the app opens the member's part («Meine Seite», docs/crew.md) or the Einsätze. In the
// start file of every device, so it stays this small and loads nothing of the part itself.

export const CREW_PATH = '/crew'
/** One made-up id per sign-in, the same for every tab: what the page keeps belongs to it (./store). */
export const SIGN_IN = 'kp.crew'
/** Signed out here, and the station or the phone's part does not know it yet: that is tried again. */
export const ENDING = 'ending'
/** A tab hands in an invite right now: whose session the next request carries is open. */
export const CHANGING = 'changing'
const MESSAGES = '?mitteilungen'
/** The member went to the Einsätze on purpose: they stay there until they come back or the app starts anew. */
const VISIT = 'kp.crew.visit'

/** The invite in a member's personal link, typed or scanned; null = no such link. */
export const inviteIn = (text: string) => /\/crew#([\w-]{20,})\s*$/.exec(text)?.[1] ?? null

export const signInMark = () => localStorage.getItem(SIGN_IN)
export function setSignInMark(mark: string | null) {
  if (mark) localStorage.setItem(SIGN_IN, mark)
  else localStorage.removeItem(SIGN_IN)
}
/** This phone signed in as a member: the app opens their page. */
export const isMemberPhone = () => ![null, ENDING, CHANGING].includes(signInMark())

let invite = ''
const waitsForInvite = new Set<() => void>()
/** The invite of the personal link somebody opened, '' = none (any more). */
export const incomingInvite = () => invite
export function setInvite(next: string) {
  invite = next
  waitsForInvite.forEach((l) => l())
}
/** ⚠️ Before the first render, and when a link opens in this tab: the invite leaves the address, so that no
 *  history, log or shared address has it. Only this page's memory does. */
export function takeInvite() {
  if (location.pathname !== CREW_PATH || location.hash.length < 2) return
  const taken = location.hash.slice(1)
  history.replaceState(null, '', CREW_PATH)
  setInvite(taken)
}
export function onInvite(listener: () => void) {
  waitsForInvite.add(listener)
  window.addEventListener('hashchange', takeInvite)
  return () => { waitsForInvite.delete(listener); window.removeEventListener('hashchange', takeInvite) }
}
export const personalLink = (of: string) => `${location.origin}${CREW_PATH}#${of}`

/** `on` = the station's `crew.enabled`. A device nobody signed in as a member opens as it always did. */
export function opensCrew(on: boolean, { pathname, search }: Pick<Location, 'pathname' | 'search'>): boolean {
  if (!on) return false
  if (pathname === CREW_PATH) return true
  // closed in the middle of a sign-in: only the member's page signs the phone on again
  const member = isMemberPhone() || signInMark() === CHANGING
  return pathname === '/' && !search && member && sessionStorage.getItem(VISIT) !== '1'
}

/** From «Meine Seite» to the Einsätze, and the way back. */
export function openEinsaetze() {
  sessionStorage.setItem(VISIT, '1')
  location.assign('/')
}
function openCrewAt(search: string) {
  sessionStorage.removeItem(VISIT)
  location.assign(`${CREW_PATH}${search}`)
}
export const openMyPage = () => openCrewAt('')
export const openMyMessages = () => openCrewAt(MESSAGES)
/** The address opens the Mitteilungen; an alarm without an answer still comes first. */
export const opensMessages = () => location.search === MESSAGES
