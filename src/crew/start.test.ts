// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { forgetMemberPhone, inviteIn, noteMemberPhone, opensCrew } from './start'

const at = (pathname: string, search = '') => ({ pathname, search })
afterEach(() => { forgetMemberPhone(); sessionStorage.clear() })

describe('what the app opens', () => {
  it('stays as it was while the module is off, also on a member\'s phone', () => {
    noteMemberPhone()
    expect([opensCrew(false, at('/crew')), opensCrew(false, at('/'))]).toEqual([false, false])
  })

  it('opens the Einsätze on a device nobody signed in as a member', () => {
    expect(opensCrew(true, at('/'))).toBe(false)
    expect(opensCrew(true, at('/karte'))).toBe(false)
    expect(opensCrew(true, at('/crew'))).toBe(true)
  })

  it('opens «Meine Seite» on a member\'s phone, but not over a link into an Einsatz or a visit there', () => {
    noteMemberPhone()
    expect(opensCrew(true, at('/'))).toBe(true)
    expect(opensCrew(true, at('/', '?incident=1'))).toBe(false)
    sessionStorage.setItem('kp.crew.visit', '1')
    expect(opensCrew(true, at('/'))).toBe(false)
  })
})

it('finds the invite in a personal link, and in nothing else', () => {
  const secret = 'Ab3-_'.repeat(8)
  expect(inviteIn(` https://front.beispiel.ch/crew#${secret}\n`)).toBe(secret)
  for (const text of ['', 'front.beispiel.ch', 'https://front.beispiel.ch/crew', `https://front.beispiel.ch/l/${secret}`]) expect(inviteIn(text), text).toBeNull()
})
