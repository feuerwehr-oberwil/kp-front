// Whether the app opens the member's part («Meine Seite», docs/crew.md) or the Einsätze. In the
// start file of every device, so it stays this small and loads nothing of the part itself.

export const CREW_PATH = '/crew'
/** This phone signed in as a member: the app opens their page. */
const MEMBER = 'kp.crew'
/** The member went to the Einsätze on purpose: they stay there until they come back or the app starts anew. */
const VISIT = 'kp.crew.visit'

/** The invite in a member's personal link, typed or scanned; null = no such link. */
export const inviteIn = (text: string) => /\/crew#([\w-]{20,})\s*$/.exec(text)?.[1] ?? null

export const isMemberPhone = () => localStorage.getItem(MEMBER) === '1'
export const noteMemberPhone = () => localStorage.setItem(MEMBER, '1')
export const forgetMemberPhone = () => localStorage.removeItem(MEMBER)

/** `on` = the station's `crew.enabled`. A device nobody signed in as a member opens as it always did. */
export function opensCrew(on: boolean, { pathname, search }: Pick<Location, 'pathname' | 'search'>): boolean {
  if (!on) return false
  if (pathname === CREW_PATH) return true
  return pathname === '/' && !search && isMemberPhone() && sessionStorage.getItem(VISIT) !== '1'
}

/** From «Meine Seite» to the Einsätze, and the way back. */
export function openEinsaetze() {
  sessionStorage.setItem(VISIT, '1')
  location.assign('/')
}
export function openMyPage() {
  sessionStorage.removeItem(VISIT)
  location.assign(CREW_PATH)
}
