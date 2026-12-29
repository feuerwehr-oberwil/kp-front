// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { CHANGING, ENDING, incomingInvite, inviteIn, isMemberPhone, opensCrew, setSignInMark, takeInvite } from './start'

const at = (pathname: string, search = '') => ({ pathname, search })
afterEach(() => { setSignInMark(null); sessionStorage.clear() })

describe('what the app opens', () => {
  it('stays as it was while the module is off, also on a member\'s phone', () => {
    setSignInMark('m')
    expect([opensCrew(false, at('/crew')), opensCrew(false, at('/'))]).toEqual([false, false])
  })

  it('opens the Einsätze on a device nobody signed in as a member', () => {
    expect(opensCrew(true, at('/'))).toBe(false)
    expect(opensCrew(true, at('/karte'))).toBe(false)
    expect(opensCrew(true, at('/crew'))).toBe(true)
  })

  it('opens «Meine Seite» on a member\'s phone, but not over a link into an Einsatz or a visit there', () => {
    setSignInMark('m')
    expect(opensCrew(true, at('/'))).toBe(true)
    expect(opensCrew(true, at('/', '?incident=1'))).toBe(false)
    sessionStorage.setItem('kp.crew.visit', '1')
    expect(opensCrew(true, at('/'))).toBe(false)
  })
})

it('opens «Meine Seite» after the app was closed in the middle of a sign-in', () => {
  setSignInMark(CHANGING)
  expect(opensCrew(true, at('/'))).toBe(true)
})

it('finds the invite in a personal link, and in nothing else', () => {
  const secret = 'Ab3-_'.repeat(8)
  expect(inviteIn(` https://front.beispiel.ch/crew#${secret}\n`)).toBe(secret)
  for (const text of ['', 'front.beispiel.ch', 'https://front.beispiel.ch/crew', `https://front.beispiel.ch/l/${secret}`]) expect(inviteIn(text), text).toBeNull()
})

it('is no member\'s phone while a sign-in or a sign-out is under way', () => {
  for (const mark of [ENDING, CHANGING]) { setSignInMark(mark); expect(isMemberPhone(), mark).toBe(false) }
})

it('takes the invite out of the address and keeps it for the page', () => {
  history.replaceState(null, '', '/crew#geheim')
  takeInvite()
  expect([location.pathname, location.hash, incomingInvite()]).toEqual(['/crew', '', 'geheim'])
  history.replaceState(null, '', '/karte#stelle')
  takeInvite()
  expect([location.hash, incomingInvite()]).toEqual(['#stelle', 'geheim'])
})
