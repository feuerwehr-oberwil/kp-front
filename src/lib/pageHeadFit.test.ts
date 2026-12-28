// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fitPageHead, foldLevel, foldRanks, partRanks } from './pageHeadFit'
import { WIDE_QUERY } from './breakpoints'
import { climbLadder, fitHead, headCrowded, HEAD_FIT_STEPS, STREET_BEFORE_STEP } from './useHeadFit'
import { addStyles, appStylesheets, stubMatchMedia } from '../test/dom.test-utils'

/** A head in the shape the pages draw: titles (h2 + quiet line) and tiles carrying ranks. */
function head(html: string): HTMLElement {
  const el = document.createElement('header')
  el.innerHTML = html
  document.body.appendChild(el)
  return el
}
const TRUPPS = `
  <div><h2>Trupps</h2><span data-fold="1 8"><span class="fold-long">Gespeichert um 23:21</span><span class="fold-short">Gespeichert</span></span></div>
  <div>
    <button data-fold="5">⚠<span class="fold-long">4 Alarme</span><span class="fold-short">4</span></button>
    <button data-fold="2">▽<span class="fold-long">Reihenfolge</span></button>
    <button data-fold="3">▦<span class="fold-long">Trupps teilen</span></button>
    <button data-fold="6">🔔<span class="fold-long">Alarmton</span></button>
    <button data-fold="7">+<span class="fold-long">Trupp anmelden</span><span class="fold-short">Trupp</span></button>
  </div>`
const folded = (h: HTMLElement) => [...h.querySelectorAll<HTMLElement>('[data-fold]')]
  .filter((p) => p.dataset.folded).map((p) => `${p.dataset.fold}:${p.dataset.folded}`)

// 28.09.2026
describe('the page head ladder (lib/pageHeadFit)', () => {
  it('one step per rank PRESENT, ascending — a missing tile costs no step', () => {
    expect(foldRanks([7, 1, 5, 1, 8, 3])).toEqual([1, 3, 5, 7, 8])
    expect(foldRanks([])).toEqual([])
    expect(partRanks('1 8')).toEqual([1, 8])
    expect(partRanks(undefined)).toEqual([])
  })

  it('a part folds once its rank has come, and a second time at its second rank', () => {
    const ranks = [1, 3, 5, 7, 8]
    expect(foldLevel(ranks, 0, [1, 8])).toBe(0)
    expect(foldLevel(ranks, 1, [1, 8])).toBe(1)   // «Gespeichert um 23:21» → «Gespeichert»
    expect(foldLevel(ranks, 4, [1, 8])).toBe(1)
    expect(foldLevel(ranks, 5, [1, 8])).toBe(2)   // → «✓»
    expect(foldLevel(ranks, 1, [3])).toBe(0)
    expect(foldLevel(ranks, 2, [3])).toBe(1)
    // the last step (the second row) keeps everything folded
    expect(foldLevel(ranks, 6, [7])).toBe(1)
  })

  it('the time goes first, then the words lowest rank first, the primary last, the row only after', () => {
    const h = head(TRUPPS)
    // «crowded» until N parts have folded: the stub stands in for the layout jsdom does not have
    let room = 0
    const crowded = () => folded(h).length < room
    expect(fitPageHead(h, crowded)).toBe(0)
    expect(h.dataset.fit).toBe('0')
    room = 1
    expect(fitPageHead(h, crowded)).toBe(1)
    expect(folded(h)).toEqual(['1 8:1'])
    room = 3
    fitPageHead(h, crowded)
    expect(folded(h)).toEqual(['1 8:1', '2:1', '3:1'])   // (DOM order) — the alarm's word still stands
    expect(h.hasAttribute('data-fit-wrap')).toBe(false)
  })

  it('then the tiles close up — and only when that is not enough either, a second row', () => {
    const h = head(TRUPPS)
    const last = foldRanks([1, 8, 5, 2, 3, 6, 7]).length
    let tries = 0
    // fits once it has closed up: every word folded, no second row
    expect(fitPageHead(h, () => ++tries <= last + 1)).toBe(last + 1)
    expect(h.hasAttribute('data-fit-tight')).toBe(true)
    expect(h.hasAttribute('data-fit-wrap')).toBe(false)
  })

  it('never crowded-free: every rank folds, the quiet line keeps its mark, and the tiles take a second row', () => {
    const h = head(TRUPPS)
    const steps = fitPageHead(h, () => true)
    expect(steps).toBe(foldRanks([1, 8, 5, 2, 3, 6, 7]).length + 2)
    // the second row has the room: the tiles open up again
    expect(h.hasAttribute('data-fit-tight')).toBe(false)
    expect(h.hasAttribute('data-fit-wrap')).toBe(true)
    expect(h.querySelector<HTMLElement>('[data-fold="1 8"]')!.dataset.folded).toBe('2')
    expect(h.querySelector<HTMLElement>('[data-fold="7"]')!.dataset.folded).toBe('1')
  })

  it('a head that got wider gives its words back (every fit starts from nothing)', () => {
    const h = head(TRUPPS)
    fitPageHead(h, () => true)
    expect(fitPageHead(h, () => false)).toBe(0)
    expect(folded(h)).toEqual([])
    expect(h.hasAttribute('data-fit-wrap')).toBe(false)
    expect(h.hasAttribute('data-fit-tight')).toBe(false)
  })

  it('a head with nothing to fold has two steps: closing up, then the second row', () => {
    const h = head('<div><h2>Material</h2><p>3 Positionen</p></div><div></div>')
    expect(fitPageHead(h, () => true)).toBe(2)
    expect(h.hasAttribute('data-fit-wrap')).toBe(true)
  })

  // Sol review, PR #702: the 390px Trupps head with every tile wrapped to 164px
  it('a head with a «Mehr» tile moves its rare tiles into it after closing up, before the second row', () => {
    const h = head(TRUPPS.replace('<button data-fold="3">', '<button data-fold="3" data-more>')
      .replace(/<\/div>\s*$/, '<button data-fold="6" data-more-tile>⋯<span class="fold-long">Mehr</span></button></div>'))
    const last = foldRanks([1, 8, 5, 2, 3, 6, 7]).length
    let tries = 0
    // closing up is not enough, the «Mehr» step is
    expect(fitPageHead(h, () => ++tries <= last + 2)).toBe(last + 2)
    expect(h.hasAttribute('data-fit-more')).toBe(true)
    expect(h.hasAttribute('data-fit-tight')).toBe(true)   // the tiles stay closed up
    expect(h.hasAttribute('data-fit-wrap')).toBe(false)
    // never enough: the second row, with every tile back out of «Mehr» and opened up
    expect(fitPageHead(h, () => true)).toBe(last + 3)
    expect(h.hasAttribute('data-fit-more')).toBe(false)
    expect(h.hasAttribute('data-fit-tight')).toBe(false)
    expect(h.hasAttribute('data-fit-wrap')).toBe(true)
  })
})

describe('the search in the head of a wide screen', () => {
  afterEach(() => vi.unstubAllGlobals())
  const SEARCH = TRUPPS.replace('</div>\n  <div>', '</div>\n  <div data-search-slot></div>\n  <div>')

  it('stands there while everything fits unfolded, and is the first thing to leave', () => {
    stubMatchMedia((q) => q === WIDE_QUERY)
    const h = head(SEARCH)
    expect(fitPageHead(h, () => false)).toBe(0)
    expect(h.hasAttribute('data-fit-search')).toBe(true)
    // too narrow with the search, wide enough without it: no word folds
    expect(fitPageHead(h, (el) => el.hasAttribute('data-fit-search'))).toBe(0)
    expect(h.hasAttribute('data-fit-search')).toBe(false)
    expect(folded(h)).toEqual([])
  })

  it('never on a smaller screen, however much room the head has', () => {
    stubMatchMedia(() => false)
    const h = head(SEARCH)
    fitPageHead(h, () => false)
    expect(h.hasAttribute('data-fit-search')).toBe(false)
  })
})

describe('the shared ladder (lib/useHeadFit · climbLadder)', () => {
  it('climbs from 0 until it fits or the steps run out', () => {
    const seen: number[] = []
    expect(climbLadder(4, (s) => seen.push(s), () => seen.length < 3)).toBe(2)
    expect(seen).toEqual([0, 1, 2])
    expect(climbLadder(2, () => {}, () => true)).toBe(2)
  })

  it('the top bar still steps its fit-N classes the same way', () => {
    const bar = document.createElement('div')
    bar.classList.add('fit-9')
    let n = 0
    expect(fitHead(bar, () => n++ < 2)).toBe(2)
    expect([...bar.classList]).toEqual(['fit-1', 'fit-2'])
    expect(fitHead(bar, () => false)).toBe(0)
    expect(bar.className).toBe('')
    expect(fitHead(bar, () => true)).toBe(HEAD_FIT_STEPS.length)
  })

  // owner pick 24a (17.11.2026): the actions fold TOGETHER, and the CSS keys that fold on its step
  it('folds every action to a tile at ONE step, the one 10-journal styles', () => {
    // what the app's global stylesheets (app.css, in its cascade order) give the bar's actions
    // at each step of the ladder – jsdom applies no @media and lays nothing out
    addStyles(...appStylesheets())
    const bar = head(`<div class="tb-actions"><button class="tb-act quiet tb-act-history">Rückgängig</button>
      <button class="tb-act">Verlauf</button><button class="tb-act tb-act-add">Eintrag</button></div>`)
    bar.classList.add('topbar')
    const step = HEAD_FIT_STEPS.indexOf('action-words') + 1
    const folded = HEAD_FIT_STEPS.map((_, i) => {
      let n = 0
      fitHead(bar, () => n++ < i + 1)
      return [...bar.querySelectorAll('.tb-act')].map((a) => getComputedStyle(a).flexDirection === 'column')
    })
    // no action keeps a ladder step of its own («Verlauf» bare first, «Eintrag» bare last)
    expect(folded).toEqual(HEAD_FIT_STEPS.map((_, i) => Array(3).fill(i + 1 >= step)))
    bar.remove()
  })
})

/* 08.10.2026, coordinator's call: on the phone the pill's street comes before ↷ and the weather —
 * they come back only with what is left once the street is whole; past the ↷ step the 112px floor
 * rules again, so a very long street does not take ↶, the Verlauf or the alarm's name with it. */
describe('the top bar · the phone street before ↷ (headCrowded)', () => {
  /** a bar whose pill title is `shown` px wide out of `full` px of text; jsdom lays nothing out */
  function bar(shown: number, full: number, phone = true) {
    const el = document.createElement('div')
    el.innerHTML = `<button class="ip-switch-btn${phone ? ' ip-switch-two' : ''}"><span class="ip-switch-title">x</span></button>`
    const title = el.querySelector<HTMLElement>('.ip-switch-title')!
    Object.defineProperties(title, {
      offsetParent: { get: () => el }, scrollWidth: { get: () => full }, clientWidth: { get: () => shown },
    })
    return el
  }
  it('collapses the weather, the Einsatzdauer and ↷ while the street is cut at all', () => {
    expect(HEAD_FIT_STEPS[STREET_BEFORE_STEP - 1]).toBe('redo')
    for (let step = 0; step < STREET_BEFORE_STEP; step++) expect(headCrowded(bar(128, 146), step)).toBe(true)
    expect(headCrowded(bar(146, 146), 0)).toBe(false) // whole: ↷ and the weather may stay
  })
  it('past ↷ a long street only counts below the 112px floor', () => {
    expect(headCrowded(bar(128, 146), STREET_BEFORE_STEP)).toBe(false)
    expect(headCrowded(bar(100, 146), STREET_BEFORE_STEP)).toBe(true)
  })
  it('the tablet\'s one-line title keeps the floor rule at every step', () => {
    expect(headCrowded(bar(128, 146, false), 0)).toBe(false)
    expect(headCrowded(bar(100, 146, false), 0)).toBe(true)
  })
  it('the tablet\'s title is whole before the next Rapport\'s time stands beside it', () => {
    const withRapport = (shown: number) => {
      const el = bar(shown, 146, false)
      el.append(Object.assign(document.createElement('button'), { className: 'tb-rapport' }))
      return el
    }
    expect(headCrowded(withRapport(128), 0)).toBe(true) // cut, above the floor: the time goes first
    expect(headCrowded(withRapport(128), 1)).toBe(false) // the time is folded: the floor rules again
    expect(headCrowded(withRapport(146), 0)).toBe(false) // whole: the time may stay
  })
  it('reads a cut part of «Stichwort · street» as a cut name (12.11.2026)', () => {
    // the parts ellipsise inside a title that itself never overflows
    const el = bar(160, 160)
    const title = el.querySelector<HTMLElement>('.ip-switch-title')!
    title.innerHTML = '<span>Wasser</span><span>·</span><span>Sägestrasse 2</span>'
    Object.defineProperties(title.children[0], { scrollWidth: { get: () => 50 }, clientWidth: { get: () => 14 } })
    expect(headCrowded(el, 0)).toBe(true)
    expect(headCrowded(el, STREET_BEFORE_STEP)).toBe(false) // 160px shown, above the floor
  })
  it('measures an arriving weather chip at its settled width, then puts the arrival back (26.11.2026)', () => {
    // the weather grows in from max-width 0 (tb-chip-in): mid-arrival its content runs 107 px past
    // the bar; settled, the bar fits. The stub's layout follows the animation's time.
    const el = bar(146, 146, false)
    const arrival = (name: string) => ({
      animationName: name, playState: 'running', currentTime: 40 as number | null,
      effect: { getComputedTiming: () => ({ endTime: 260 }) },
    })
    let anims = [arrival('tb-chip-in')]
    el.getAnimations = () => anims as unknown as Animation[]
    const settled = () => anims.every((x) => (x.currentTime ?? 0) >= 259)
    let room = 983
    Object.defineProperties(el, {
      scrollWidth: { get: () => (settled() ? 983 : 977) }, clientWidth: { get: () => (settled() ? room : 870) },
    })
    expect(headCrowded(el, 0)).toBe(false)
    expect(anims[0].currentTime).toBe(40) // the arrival goes on from where it was
    // a bar that overflows even with the chip grown is crowded, arrival or not
    room = 930
    expect(headCrowded(el, 0)).toBe(true)
    room = 983
    // another animation (a pulse) is not an arrival: its overflow is real
    anims = [arrival('pulse')]
    expect(headCrowded(el, 0)).toBe(true)
  })
  it('fitHead hands the step to the judge: a cut street stops the climb right after ↷', () => {
    const el = bar(128, 146)
    expect(fitHead(el)).toBe(STREET_BEFORE_STEP)
  })
})

// owner, 24.12.2026: «not constantly shown unless enough space, Einsatzdaten are higher prio» – the
// time of the next Rapport is the first thing the bar folds, whole, and nothing else gives for it
describe('the top bar · the next Rapport gives way first', () => {
  const PARTS = {
    rapport: '.tb-rapport', phoneRapport: '.ip-switch-rapport', weather: '.tb-weather-cond',
    uhr: '.tb-einsatzuhr:not(.tb-rapport)', redo: '.tb-act-redo', title: '.ip-switch-title',
  }

  it('is the ladder\'s first step: only the time goes there, and it stays gone while the Einsatzdaten go after it', () => {
    expect(HEAD_FIT_STEPS[0]).toBe('next-rapport')
    addStyles(...appStylesheets())
    const bar = head(`<button class="ip-switch-btn"><span class="ip-switch-title">Schlossgasse 9</span>
      <span class="ip-switch-clock"><b>1:05</b><span class="ip-switch-rapport"><b>02:30</b></span></span></button>
      <button class="stat tb-einsatzuhr"><b>1:05</b></button><button class="stat tb-einsatzuhr tb-rapport"><b>02:30</b></button>
      <div class="tb-actions"><button class="tb-act tb-act-history tb-act-redo">Wiederherstellen</button>
      <div class="tb-weather-wrap"><span class="tb-weather-cond"></span></div></div>`)
    bar.classList.add('topbar')
    /** which parts are gone (`display: none`) when the ladder stops at `step` */
    const goneAt = (step: number) => {
      let n = 0
      fitHead(bar, () => n++ < step)
      return Object.entries(PARTS).filter(([, sel]) => getComputedStyle(bar.querySelector(sel)!).display === 'none').map(([k]) => k)
    }
    expect(goneAt(0)).toEqual([])
    expect(goneAt(1)).toEqual(['rapport', 'phoneRapport'])
    expect(goneAt(HEAD_FIT_STEPS.indexOf('weather-compact') + 1)).toEqual(['rapport', 'phoneRapport', 'weather'])
    expect(goneAt(HEAD_FIT_STEPS.length)).toEqual(Object.keys(PARTS))
    bar.remove()
  })
})
