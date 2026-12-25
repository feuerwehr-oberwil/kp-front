// @vitest-environment jsdom
// On a phone the ringing question waits while an alarm stands open; put aside, the question comes.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { stubMatchMedia } from '../test/dom.test-utils'
import type { Meldung } from '../lib/meldungen'
import type { TruppWatchSwitch } from '../lib/native/useTruppWatch'
import { foldMeldungen, getMeldungen, unfoldMeldungen, useMeldung, useMeldungenAside } from '../lib/useMeldung'
import { TruppWatchMeldung } from './TruppWatchMeldung'

const alarm: Meldung = { id: 'az', kind: 'atemschutz', tone: 'alarm', title: 'überfällig' }
const watch = (ask: TruppWatchSwitch['ask']) => ({ ask, retry: () => {}, turn: async () => {}, notNow: () => {} }) as unknown as TruppWatchSwitch
function Strip({ ask }: { ask: TruppWatchSwitch['ask'] }) {
  useMeldungenAside() // the sign in the top bar: without one no row can be put aside
  useMeldung(alarm)
  return <TruppWatchMeldung watch={watch(ask)} canEdit />
}
const ids = () => getMeldungen().map((m) => m.id)

let phone = true
beforeEach(() => { phone = true; stubMatchMedia(() => phone) })
afterEach(() => { cleanup(); unfoldMeldungen() })

it('waits for the open alarm and comes when that is put aside', () => {
  render(<Strip ask="ring" />)
  expect(ids()).toEqual(['az'])
  act(() => foldMeldungen([alarm]))
  expect(ids()).toEqual(['az', 'trupp-watch'])
})

it('never waits when the ringing failed, nor on a tablet', () => {
  render(<Strip ask="failed" />)
  expect(ids()).toContain('trupp-watch')
  cleanup()
  phone = false
  render(<Strip ask="ring" />)
  expect(ids()).toContain('trupp-watch')
})
