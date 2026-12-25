// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { PersonsChip } from './PersonsChip'
import { personsOverview } from '../lib/personsOverview'
import type { Entity } from '../types'

afterEach(cleanup)
// jsdom has no layout: the scroll of an opened head is a spy
const scrolled = vi.fn(function (this: Element) { return this.textContent })
Element.prototype.scrollIntoView = scrolled

/* The «Personen» chip and its card (24.12.2026): shown only with a counted symbol, a head per
 * Status that folds, «gerettet» shut at each opening, a row goes to its symbol. */

const sym = (id: string, over: Partial<Entity> = {}) =>
  ({ id, entity: { id, kind: 'symbol' as const, layer: 'taktisch', coord: [7.55, 47.51] as [number, number], symbol: 'VKF Rettungen', ...over } })
const names = { plan: (id: string) => id, storey: (f: number) => `${f}. OG`, karte: 'Karte' }
const scene = personsOverview([
  sym('a', { count: 3, label: 'Klasse 4b', floor: 1, fields: { Status: 'vermisst' } }),
  sym('b', { fields: { Status: 'vermisst' } }),
  sym('c', { count: 7, label: 'Klasse 5a', fields: { Status: 'gerettet' } }),
  sym('p', { symbol: 'VKF Patientensammelstelle', count: 4, label: 'Vorplatz Nord' }),
], names)

const chip = () => screen.getByRole('button', { name: /Personenübersicht zeigen/ })
const head = (status: string) => screen.getByRole('button', { name: new RegExp(`${status}\\s*\\d+ Symbol`) })
const rows = () => within(screen.getByRole('dialog')).getAllByRole('button').filter((b) => b.classList.contains('list-row')).map((b) => b.textContent)

describe('PersonsChip', () => {
  it('says what the number is, and falls back to the number where its row has no room', () => {
    const at = (left: number, right: number) => ({ left, right, top: 700, bottom: 750 }) as DOMRect
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: Element) { return this.className === 'view-bar' ? at(bar, bar + 200) : this.className === 'wb-floor-add-down' ? at(storey, storey + 60) : at(100, 320) })
    let bar = 900, storey = 500
    const row = <><div className="wb-botleft"><PersonsChip overview={scene} onGo={() => {}} /></div><div className="wb-floor-add-down" /><div className="view-bar" /></>
    const short = () => chip().parentElement!.hasAttribute('data-short')
    try {
      render(row)
      expect(chip().textContent).toBe('Personen·4nicht gerettet')
      expect(short()).toBe(false)
      cleanup()
      bar = 325
      render(row)
      expect(short()).toBe(true)
      cleanup()
      // the Gebäude's «+ UG» stands in the middle, above the row's own foot
      bar = 900; storey = 300
      render(row)
      expect(short()).toBe(true)
    } finally { rect.mockRestore() }
    cleanup()
    render(<PersonsChip overview={scene} compact onGo={() => {}} />)
    expect(chip().textContent).toBe('4Personen')
  })

  it('draws nothing while no counted symbol stands on the picture', () => {
    const { container } = render(<PersonsChip overview={personsOverview([sym('x', { symbol: 'FW Messpunkt' })], names)} onGo={() => {}} />)
    expect(container.innerHTML).toBe('')
  })

  it('the chip wears the persons not yet rescued and says what the number counts', () => {
    render(<PersonsChip overview={scene} onGo={() => {}} />)
    expect(chip().textContent).toBe('Personen·4nicht gerettet')
    expect(chip().getAttribute('aria-label')).toBe('Personenübersicht zeigen – 4 noch nicht gerettet')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('the card: a head per Status with its sum, «gerettet» folded shut, the collection points below', () => {
    render(<PersonsChip overview={scene} onGo={() => {}} />)
    fireEvent.click(chip())
    expect(head('vermisst').textContent).toBe('4vermisst2 Symbole')
    expect(head('vermisst').getAttribute('aria-expanded')).toBe('true')
    expect(head('gerettet').textContent).toBe('7gerettet1 Symbol')
    expect(head('gerettet').getAttribute('aria-expanded')).toBe('false')
    // a symbol with no Beschriftung reads «Rettung»; the rescued row is not drawn while shut
    expect(rows()).toEqual(['3Klasse 4b1. OG', '1RettungKarte', '4PatientensammelstelleVorplatz NordKarte'])
    expect(screen.getByText('4 noch nicht gerettet')).toBeTruthy()
  })

  it('a tap on a head folds or opens its rows, and each opening of the card starts again', () => {
    render(<PersonsChip overview={scene} onGo={() => {}} />)
    fireEvent.click(chip())
    scrolled.mockClear()
    fireEvent.click(head('gerettet'))
    // the opened rows come into sight: the last row, then the head
    expect(scrolled.mock.results.map((r) => r.value)).toEqual(['7Klasse 5aKarte', '7gerettet1 Symbol'])
    fireEvent.click(head('vermisst'))
    expect(scrolled).toHaveBeenCalledTimes(2)
    expect(rows()).toEqual(['7Klasse 5aKarte', '4PatientensammelstelleVorplatz NordKarte'])
    fireEvent.click(chip())
    fireEvent.click(chip())
    expect(rows()).toEqual(['3Klasse 4b1. OG', '1RettungKarte', '4PatientensammelstelleVorplatz NordKarte'])
  })

  it('a tap on a row goes to its symbol and closes the card', () => {
    const onGo = vi.fn()
    render(<PersonsChip overview={scene} onGo={onGo} />)
    fireEvent.click(chip())
    fireEvent.click(screen.getByText('Klasse 4b'))
    expect(onGo).toHaveBeenCalledTimes(1)
    expect(onGo.mock.calls[0][0]).toMatchObject({ id: 'a', at: { surface: 'map' } })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
