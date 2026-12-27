// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The help has to speak this station's numbers, so the doctrine is stubbed to something that is
// deliberately NOT the shipped default — a test that passes on 5/60 would pass on a hard-coded
// string too.
vi.mock('../lib/deploymentConfig', () => ({
  atemschutzDoctrine: () => ({
    contactIntervalMin: 8, contactGraceSec: 90, pressureStep: 20, alarmBar: 80,
    defaultFunkkanal: 11, funkkanalMin: 1, funkkanalMax: 99,
    defaultPressureBar: 300, pressureMax: 320, cylinderLiters: 7, estConsumptionLPerMin: 50,
  }),
  getDeploymentConfig: () => station.cfg,
}))
// the station's config as lib/lernen reads it – `{}` is a station that set nothing
const station = vi.hoisted(() => ({ cfg: {} as { identity?: { clipsUrl?: string } } }))

import { HelpOverlay } from './HelpOverlay'
import { HELP_CLIPS } from '../lib/lernen'
import { helpCopy as de } from '../config/copy/de/help'
import { helpCopy as en } from '../config/copy/en/help'
import { helpCopy as fr } from '../config/copy/fr/help'
import { helpCopy as it_ } from '../config/copy/it/help'
import { applyLocale, getCopy } from '../config/copy'
import { getHelpText, loadHelpCopy } from '../config/copy/help'
import type { HelpBlock } from '../config/copy/de/help'
// The Verwaltung's nav labels come from the admin texts' own modules: they are what /admin renders,
// and they stay put however the catalogue loads them (the admin part is not always in `Copy`).
import { adminCopy as adminDe } from '../config/copy/de/admin'
import { adminCopy as adminEn } from '../config/copy/en/admin'
import { adminCopy as adminFr } from '../config/copy/fr/admin'
import { adminCopy as adminIt } from '../config/copy/it/admin'

// unmount after each test: the scroll-spy's frame must not land after the DOM is torn down
afterEach(() => { cleanup(); station.cfg = {} })

describe('HelpOverlay states THIS station’s thresholds', () => {
  it('names the amber interval and the Nachfrist that follows it', () => {
    // ⚠️ The line used to read «rot Überfällig (kein Kontakt innert ~5 Min.)», which was wrong
    // twice over: red fires at Intervall + Nachfrist, and both are per-station. A help text that
    // teaches the wrong safety threshold is worse than no help text.
    render(<HelpOverlay onClose={vi.fn()} />)
    // the phrase is a **bold** run, so read the whole list item it lives in
    const line = screen.getByText(/seit letztem Kontakt/).closest('li')?.textContent ?? ''
    expect(line).toContain('8 min')
    expect(line).toContain('90 s')
  })

  it('does not present the Ebenen groups as things every station has', () => {
    render(<HelpOverlay onClose={vi.fn()} />)
    // the overlay renders the section twice on a wide viewport (TOC + body)
    expect(screen.getAllByText(/nichts davon ist mitgeliefert/).length).toBeGreaterThan(0)
  })
})

// ⚠️ A rare user opens the help with one question and types the word that is on the button
// (rare-user sweep 17.11.2026, ENTRY.5 / HIDDEN.3): «eröffnen» and «Alle Einsätze» used to find
// nothing, because the help said «Neuer Einsatz» and «Einsätze» – words on no screen.
describe('the help search finds what a rare user types', () => {
  // jsdom has no Element.scrollTo; a search scrolls the result list back to its top
  beforeAll(() => { Element.prototype.scrollTo = vi.fn() })
  const hits = (q: string) => {
    render(<HelpOverlay onClose={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Hilfe durchsuchen …'), { target: { value: q } })
    return screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
  }
  it.each([
    ['eröffnen', 'Einsätze verwalten'],
    ['Alle Einsätze', 'Einsätze verwalten'],
    ['Übung', 'Einsätze verwalten'],
    ['PIN', 'Anmelden & Rollen'],
    ['Betrachter', 'Anmelden & Rollen'],
    ['Testalarm', 'Alarme auf diesem Gerät'],
    ['Notfall', 'Trupps & Atemschutz\u00ADüberwachung'],
    ['Messpunkt', 'Zeichnen & Symbole'],
    ['Präsentieren', 'Teilen & Präsentieren'],
    ['Unterschriften', 'Rapport & Abschluss'],
    ['Übergabe', 'Rapport & Abschluss'],
    ['GeoJSON', 'Rapport & Abschluss'],
    ['Personenübersicht', 'Karte – die taktische Karte'],
    ['Übernimmst du die Tafel', 'Teilen & Präsentieren'],
    ['derselbe Einsatz', 'Mehrgeräte & Offline'],
    ['ohne Netz', 'Einsätze verwalten'],
  ])('«%s» → %s', (q, section) => {
    expect(hits(q)).toContain(section)
  })
})

describe('HelpOverlay · the clip line under a section title (lib/lernen)', () => {
  const sectionOf = (id: string) => document.getElementById(`help-${id}`) as HTMLElement

  it('links a mapped section to its clip, in a new tab', () => {
    render(<HelpOverlay onClose={vi.fn()} />)
    const link = sectionOf('atemschutz').querySelector('h3 + a.help-clip') as HTMLAnchorElement
    expect(link.href).toBe('https://lernen.kp-front.ch/?app=front&clip=trupps-anmelden')
    expect(link.target).toBe('_blank')
    expect(link.rel).toBe('noopener')
    expect(link.textContent).toBe('Video: Trupp anmelden · 1:38')
  })

  it('draws no line for a section without a clip', () => {
    render(<HelpOverlay onClose={vi.fn()} />)
    expect(sectionOf('verwaltung').querySelector('a')).toBeNull()
  })

  it('follows the station’s own site', () => {
    station.cfg = { identity: { clipsUrl: 'https://clips.example.ch/fw/' } }
    render(<HelpOverlay onClose={vi.fn()} />)
    expect((sectionOf('plan').querySelector('a.help-clip') as HTMLAnchorElement).href)
      .toBe('https://clips.example.ch/fw/?app=front&clip=gebaeude-plaene')
  })

  it('never links another scheme – a cached non-http value falls back to the default site', () => {
    station.cfg = { identity: { clipsUrl: 'javascript:alert(1)' } }
    render(<HelpOverlay onClose={vi.fn()} />)
    expect((sectionOf('plan').querySelector('a.help-clip') as HTMLAnchorElement).href)
      .toBe('https://lernen.kp-front.ch/?app=front&clip=gebaeude-plaene')
  })

  it('switched off, the help has no link at all – it renders as before the clips', () => {
    station.cfg = { identity: { clipsUrl: 'off' } }
    render(<HelpOverlay onClose={vi.fn()} />)
    expect(document.querySelector('.help-clip, .help-content a')).toBeNull()
    // and every section still opens with its title followed straight by its text
    for (const sec of document.querySelectorAll('.help-sec')) {
      expect(sec.firstElementChild?.tagName).toBe('H3')
      expect(sec.children[1]?.tagName).not.toBe('A')
    }
  })

  it('maps real help sections only, in every language', () => {
    for (const [locale, copy] of Object.entries({ de, en, fr, it: it_ })) {
      const ids = new Set((copy.helpText?.sections ?? []).map((s) => s?.id))
      for (const key of Object.keys(HELP_CLIPS)) expect(ids.has(key), `${locale}: ${key}`).toBe(true)
    }
  })
})

// The help follows the app: it names a button by the word the button shows, read here from the
// same copy keys the app renders – in every locale (full sweep 03.12.2026: the help still said
// «Bearbeiten», «Einsatz teilen» and «[[U]] Umkreis» after the app had renamed them).
describe('the help names the buttons by the app’s own words', () => {
  afterEach(() => applyLocale('de-CH'))
  const section = (id: string) => getHelpText().sections.find((s) => s.id === id)?.blocks ?? []
  const text = (blocks: HelpBlock[]) => blocks.map((b) => ('items' in b ? b.items.join(' ') : 'text' in b ? b.text : '')).join(' ')

  it.each(['de-CH', 'en', 'fr', 'it'])('%s', async (locale) => {
    await applyLocale(locale)
    await loadHelpCopy()
    const c = getCopy()
    const card = c.incidentSwitcher
    expect(text(section('einsatz'))).toContain(`**${card.editMetaShort}** (`)
    for (const word of [card.shareShort, c.presentation.title, card.archiveShort]) expect(text(section('einsatz'))).toContain(`**${word}**`)
    expect(text(section('atemschutz'))).toContain(`**⋯ ${c.atemschutz.cardMenuWord}**`)
    // …and the menu's own close line, not only the card summary
    const items = section('einsatz').flatMap((b) => ('items' in b ? b.items : []))
    expect(items.some((i) => i.startsWith(`**${card.archiveShort}** `))).toBe(true)
    // a template's {placeholder} reads «…» in the help
    const said = (t: string) => t.replace(/\{\w+\}/g, '…')
    const az = c.atemschutz
    const trupps = text(section('atemschutz'))
    for (const word of [az.sectionTeam, az.teamSearchPlaceholder, said(az.teamGuestAdd), az.showOnMap, az.showOnPlan, az.shareLink, az.headMoreWord]) expect(trupps).toContain(`**${word}**`)
    expect(text(section('einsatz'))).toContain(`**${c.abschluss.reportMissing}**`)
    expect(text(section('einsatz'))).toContain(`**${said(c.abschluss.reportBeforeNachtrag)}**`)
    const P = c.preflight
    for (const word of [P.shareCreate, P.shareKindFull, P.shareRevoke, P.tabs.beilagen]) expect(text(section('links'))).toContain(`**${word}**`)
    expect(text(section('rapport'))).toContain(`**${c.abschluss.complete}**`)
    const lasso = c.mapTools.find((t) => t.id === 'select')
    expect(text(section('tastatur'))).toContain(`[[W]] ${lasso && 'alt' in lasso ? lasso.alt.label : ''} ·`)
    // the tablet rail's module example is the rail's own word (`karte.planRow`)
    expect(text(section('ueberblick'))).toContain(`«${c.karte.planRow.replace('{m}', '1')}»`)
    const circle = c.mapTools.find((t) => t.id === 'circle')
    expect(text(section('tastatur'))).toContain(`[[U]] ${circle && 'short' in circle ? circle.short : ''} ·`)
    // the tablet rail shows each Modul and the Gebäude on its own – «Pläne» is the phone's field
    const railPlans = `**${c.navRail.plansGroup}**`
    expect(text(section('ueberblick').filter((b) => b.kind === 'list' && b.only === 'wide'))).not.toContain(railPlans)
    expect(text(section('ueberblick').filter((b) => b.kind === 'list' && b.only === 'phone'))).toContain(railPlans)
  })

  it.each(['de-CH', 'en', 'fr', 'it'])('%s – what 0.14 added', async (locale) => {
    await applyLocale(locale)
    await loadHelpCopy()
    const c = getCopy()
    const has = (id: string, words: string[]) => { for (const w of words) expect(text(section(id))).toContain(`**${w}**`) }
    const az = c.atemschutz
    const P = c.preflight
    const D = c.duplicateReview
    has('lage', [c.building.personsChip, c.building.personsTitle])
    has('atemschutz', [az.scanButton, az.scanTake.split(' · ')[0]])
    has('links', [az.handoverAsk, az.handoverConfirm, az.shareLink])
    has('rapport', [P.sectionUebergabe, P.uebergabeZustandLabel, P.handoverSheetPdf, P.geojsonExport, ...Object.values(P.tabs)])
    has('sync', [D.title, D.review, D.separate])
  })

  // A Tafel photo page measures against a known length: the Massstab item names the photo page and
  // the example the app's own first step gives («z. B. einer Türbreite»).
  it.each(['de-CH', 'en', 'fr', 'it'])('%s – Massstab on a photo page', async (locale) => {
    await applyLocale(locale)
    await loadHelpCopy()
    const c = getCopy()
    const scaleItem = section('plan').flatMap((b) => ('items' in b ? b.items : [])).find((i) => i.startsWith(`**${c.whiteboard.scale.tool}**`))
    const [, example] = c.whiteboard.dockHints.scaleStep1Photo.split(', ')
    expect(example).toBeTruthy()
    expect(scaleItem).toContain(`**${c.tafel.photoTitle}**`)
    expect(scaleItem).toContain(example)
  })

  // A Tafel photo page (#964): one Plan item says how to add one – the three «+ Seite» entries by
  // the strip's own words –, the Rapport's print-menu tick that prints it, and how it goes away again.
  it.each(['de-CH', 'en', 'fr', 'it'])('%s – the Tafel photo pages', async (locale) => {
    await applyLocale(locale)
    await loadHelpCopy()
    const c = getCopy()
    const T = c.tafel
    const items = section('plan').flatMap((b) => ('items' in b ? b.items : [])).filter((i) => i.includes(`**${T.photoTake}**`))
    expect(items).toHaveLength(1)
    for (const word of [`+ ${T.addPage}`, T.photoLibrary, T.photoVerlauf, c.preflight.printMenu, T.photoKind, T.removePage]) expect(items[0]).toContain(`**${word}**`)
  })

  // The sections #938 did not touch, checked against the app in the same sweep: the Trupp form's
  // fields, the Anwesenheit's state word, the composer's «Pendenz» menu and paper-clip, the
  // Rapport's open points, the Gebäude sheet, «Nur ansehen» and the Verwaltung's path.
  it.each(['de-CH', 'en', 'fr', 'it'])('%s – the rest of the help', async (locale) => {
    await applyLocale(locale)
    await loadHelpCopy()
    const c = getCopy()
    const has = (id: string, words: string[]) => { for (const w of words) expect(text(section(id))).toContain(`**${w}**`) }
    const az = c.atemschutz
    has('atemschutz', [az.zielLabel, az.lineNoLabel, az.lineTyped])
    const A = c.anwesenheit
    expect(text(section('anwesenheit'))).toContain(`**${A.statusFrei} → ${A.statusPresent} → ${A.statusLeft} → ${A.statusFrei}**`)
    const J = c.journal
    has('verlauf', [J.record, J.photo, J.attachUpload, J.pendenzButton, J.pendenzNoRemind, J.pendenzUrgent, J.pendenzNotOpen,
      J.linkPendenzTitle, J.pendenzRemindHead, J.reminderExact, ...J.reminderChips.map((n) => J.pendenzRemindMins.replace('{n}', String(n)))])
    // every open point the Rapport's «Kontrolle» can list, by the word its list shows
    for (const step of Object.values(c.abschluss.steps)) expect(text(section('rapport')).toLowerCase()).toContain(step.toLowerCase())
    has('plan', [c.whiteboard.facts.switchBuilding])
    has('sync', [c.incidentSwitcher.viewOnly])
    // …and the reminder item names the Meldung it behaves differently on
    const remind = section('verlauf').flatMap((b) => ('items' in b ? b.items : [])).find((i) => i.includes(`**${J.pendenzRemindHead}**`))
    expect(remind).toContain(`**${J.noteOnTitle}**`)
    // the Arbeitsmappe's path: its group, then its own entry («unter» in de, «›» in the others)
    const base = adminDe.admin.nav
    const nav = { 'de-CH': base, en: adminEn.admin?.nav, fr: adminFr.admin?.nav, it: adminIt.admin?.nav }[locale]
    const fleet = nav?.groupObjects ?? base.groupObjects
    const mappe = nav?.arbeitsmappe?.label ?? base.arbeitsmappe.label
    const path = locale === 'de-CH' ? `**${fleet}** unter **${mappe}**` : `**${fleet} › ${mappe}**`
    expect(text(section('verwaltung'))).toContain(path)
  })
})
