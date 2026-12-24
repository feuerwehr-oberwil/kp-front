import { describe, expect, it } from 'vitest'
import { applyFormDelta, formAnno, newFormPage, putField, type BoardFormData } from './boardForm'
import { BUNDLED_TEMPLATES } from './boardTemplates'
import { nextRapport, rapportPassed } from './nextRapport'

const FKS = BUNDLED_TEMPLATES[0]
const rapportPage = FKS.pages.find((p) => p.id === 'rapport')!
/** local wall clock on 24.12.2026 (25.12. past midnight), as ms – the reader works in local time */
const at = (h: number, mi: number, day = 24) => new Date(2026, 11, day, h, mi, 20).getTime()
const blank = (h: number, mi: number) => newFormPage(FKS, rapportPage, {}, new Date(at(h, mi)).toISOString())
const zeit = (d: BoardFormData, value: string, when?: number) => putField(d, 'naechster-rapport', 'zeit', value, when)

describe('the time of the next Rapport, read off the Tafel', () => {
  it('reads «Zeit» of the page «Rapport», with when it was written and the page’s name', () => {
    const r = nextRapport([formAnno(zeit(blank(1, 0), '02:30', at(1, 13)))], 'de')
    expect(r).toEqual({ time: '02:30', due: new Date(2026, 11, 24, 2, 30).getTime(), writtenAt: at(1, 13), page: 'Rapport' })
  })

  it('is nothing without a page «Rapport», with an empty «Zeit», or with a text that is no time', () => {
    const konzept = formAnno(newFormPage(FKS, FKS.pages.find((p) => p.id === 'konzept')!, {}, new Date(at(1, 0)).toISOString()))
    expect(nextRapport(undefined)).toBeNull()
    expect(nextRapport([konzept])).toBeNull()
    expect(nextRapport([formAnno(blank(1, 0))])).toBeNull()
    expect(nextRapport([formAnno(zeit(blank(1, 0), '2:3', at(1, 13)))])).toBeNull()
  })

  it('reads by the ids: a page or a field under another id shows nothing', () => {
    const renamed = { ...zeit(blank(1, 0), '02:30', at(1, 13)), page: { ...rapportPage, id: 'lagerapport' } }
    expect(nextRapport([formAnno(renamed)])).toBeNull()
    expect(nextRapport([formAnno(putField(blank(1, 0), 'naechster-rapport', 'uhrzeit', '02:30', at(1, 13)))])).toBeNull()
  })

  it('takes the cell that was written last of several pages', () => {
    const first = formAnno(zeit(blank(1, 0), '02:30', at(1, 13)))
    const second = formAnno(zeit(blank(2, 40), '04:00', at(2, 45)))
    expect(nextRapport([first, second], 'de')).toMatchObject({ time: '04:00', page: 'Rapport 2' })
    // the first page's time is corrected after the second page was written: it counts again
    const corrected = { ...first, form: zeit(first.form, '03:15', at(2, 50)) }
    expect(nextRapport([corrected, second], 'de')).toMatchObject({ time: '03:15', page: 'Rapport' })
  })

  it('a replayed edit counts by when it happened: the audit row stamps the cell it writes', () => {
    const first = formAnno(zeit(blank(1, 0), '02:30', at(1, 13)))
    const second = formAnno(zeit(blank(2, 40), '04:00', at(2, 45)))
    const edit = (value: string) => ({ ...first, form: applyFormDelta(first.form, [{ k: 'f|naechster-rapport|zeit', new: value }], at(2, 50)) })
    expect(nextRapport([edit('03:15'), second], 'de')).toMatchObject({ time: '03:15', page: 'Rapport', writtenAt: at(2, 50) })
    // …and a replayed clear of that cell means «no time», though the second page still holds one
    expect(nextRapport([edit(''), second])).toBeNull()
  })

  it('keeps the value when a new empty «Rapport 2» is added', () => {
    const first = formAnno(zeit(blank(1, 0), '02:30', at(1, 13)))
    expect(nextRapport([first, formAnno(blank(2, 40))])).toMatchObject({ time: '02:30' })
  })

  it('counts a cleared cell as «no time», also beside an older page with a time', () => {
    const first = formAnno(zeit(blank(1, 0), '02:30', at(1, 13)))
    const cleared = formAnno(zeit(zeit(blank(2, 40), '04:00', at(2, 45)), '', at(3, 0)))
    expect(nextRapport([first, cleared])).toBeNull()
    expect(nextRapport([{ ...first, form: zeit(first.form, '', at(1, 20)) }])).toBeNull()
  })

  it('leaves out a page that was taken off the Tafel', () => {
    const first = formAnno(zeit(blank(1, 0), '02:30', at(1, 13)))
    const second = formAnno({ ...zeit(blank(2, 40), '04:00', at(2, 45)), removedAt: at(2, 50) })
    expect(nextRapport([first, second])).toMatchObject({ time: '02:30' })
  })

  it('counts a value without a stamp from the page’s creation', () => {
    expect(nextRapport([formAnno(zeit(blank(1, 0), '02:30'))])).toMatchObject({ due: new Date(2026, 11, 24, 2, 30).getTime(), writtenAt: null })
  })
})

describe('when the next Rapport has passed', () => {
  const due = (value: string, h: number, mi: number) => nextRapport([formAnno(zeit(blank(1, 0), value, at(h, mi)))])!

  it('means the first HH:MM after the cell was written, the next day too', () => {
    expect(due('02:30', 1, 13).due).toBe(new Date(2026, 11, 24, 2, 30).getTime())
    expect(due('00:30', 23, 50).due).toBe(new Date(2026, 11, 25, 0, 30).getTime())
    // written in the minute it names: that minute, not the next day
    expect(due('01:13', 1, 13).due).toBe(new Date(2026, 11, 24, 1, 13).getTime())
  })

  it('is ahead until its minute is over, then passed', () => {
    const r = due('02:30', 1, 13)
    expect(rapportPassed(r, at(2, 29))).toBe(false)
    expect(rapportPassed(r, new Date(2026, 11, 24, 2, 30, 59).getTime())).toBe(false)
    expect(rapportPassed(r, new Date(2026, 11, 24, 2, 31).getTime())).toBe(true)
    expect(rapportPassed(r, at(9, 0, 25))).toBe(true)
  })
})
