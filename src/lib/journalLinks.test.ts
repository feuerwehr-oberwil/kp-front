import { describe, expect, it } from 'vitest'
import type { JournalLink } from './journalLinks'
import { journalVocabulary, keepVocabulary, linkMarkup, linkParts, linkRanges, suggestNext } from './journalLinks'
import { suggestLinks } from './journalEntry'
import type { AttendanceState, Person, TimelineEvent, Trupp } from '../types'

const vocab: JournalLink[] = [
  { name: 'Meier', kind: 'person' },
  { name: 'Meier Anna', kind: 'person' },
  { name: 'TLF', kind: 'vehicle' },
  { name: 'Ölbinder', kind: 'material' },
  { name: 'Gr. 1 (Kdo)', kind: 'group' },
]

describe('linkRanges', () => {
  it('⚠️ takes the LONGEST match, so «Meier» inside «Meier Anna» cannot claim half of it', () => {
    const text = 'Meier Anna meldet'
    const r = linkRanges(text, vocab)
    expect(r).toHaveLength(1)
    expect(text.slice(r[0].start, r[0].end)).toBe('Meier Anna')
  })

  it('finds every kind, in reading order', () => {
    const text = 'TLF bringt Ölbinder, Gr. 1 (Kdo) alarmiert'
    expect(linkRanges(text, vocab).map((r) => r.kind)).toEqual(['vehicle', 'material', 'group'])
  })

  it('matches whatever case was typed at 3am', () => {
    expect(linkRanges('tlf unterwegs', vocab).map((r) => r.kind)).toEqual(['vehicle'])
  })

  it('marks nothing in a sentence that names nothing', () => {
    expect(linkRanges('Kellerbrand bestätigt', vocab)).toEqual([])
  })

  // ⚠️ The command posts are the one term short enough to hide inside ordinary words — and the
  // words it hides in are exactly the ones a Verlauf is full of.
  describe('a `word` term (EL, Stv. EL)', () => {
    const withEl: JournalLink[] = [...vocab, { name: 'EL', kind: 'person', word: true, role: 'Widmer Céline' }]

    it('marks it standing on its own, and carries the holder as its suffix', () => {
      const r = linkRanges('EL → Sanität: Lage stabil', withEl)
      expect(r).toHaveLength(1)
      expect(r[0]).toMatchObject({ start: 0, end: 2, role: 'Widmer Céline' })
    })

    it('does NOT mark it inside Melder, Keller, Schnellangriff or Winkel', () => {
      expect(linkRanges('Melder 3 im Keller, Schnellangriff am Winkel', withEl)).toEqual([])
    })

    it('still marks it against punctuation, which is where it usually stands', () => {
      expect(linkRanges('Rückmeldung an EL, Trupp 2 zurück', withEl)).toHaveLength(1)
      expect(linkRanges('(EL)', withEl)).toHaveLength(1)
    })
  })

  // ⚠️ 03.09. Rapport: the Partnerorganisation «Polizei» printed bolded INSIDE «Kantonspolizei»,
  // which reads as the record naming an organisation that was never there. Whole words are the
  // rule for every kind now, not just for the command posts.
  describe('whole words, every kind', () => {
    const withOrg: JournalLink[] = [...vocab, { name: 'Polizei', kind: 'partner' }]

    it('does NOT mark a term that merely sits inside a longer word', () => {
      expect(linkRanges('Kantonspolizei vor Ort', withOrg)).toEqual([])
      expect(linkRanges('Ölbinderfass geleert', vocab)).toEqual([])
    })

    it('marks it standing on its own, whatever case it was typed in', () => {
      const r = linkRanges('Polizei vor Ort', withOrg)
      expect(r).toHaveLength(1)
      expect(r[0]).toMatchObject({ start: 0, end: 7, kind: 'partner' })
      expect(linkRanges('polizei vor Ort', withOrg)).toHaveLength(1)
    })

    it('…and still marks it against the punctuation a sentence puts around it', () => {
      expect(linkRanges('Meldung an Polizei, dann Rückzug', withOrg)).toHaveLength(1)
      expect(linkRanges('(Polizei)', withOrg)).toHaveLength(1)
    })
  })
})

// An entry carries the odd address — the Meldung's ticket, a Merkblatt, the Wetterradar somebody
// was reading off. It is prose while it is typed and a link everywhere it is read.
describe('addresses', () => {
  it('finds both spellings, and gives the bare «www.» its scheme', () => {
    const urls = linkParts('Merkblatt https://vkf.ch/a und www.wetter.ch', vocab).filter((p) => p.kind === 'url')
    expect(urls.map((u) => u.text)).toEqual(['https://vkf.ch/a', 'www.wetter.ch'])
    expect(urls.map((u) => u.href)).toEqual(['https://vkf.ch/a', 'https://www.wetter.ch'])
  })

  it('leaves the sentence its own punctuation', () => {
    const one = (text: string) => linkParts(text, vocab).find((p) => p.kind === 'url')?.text
    expect(one('siehe www.vkf.ch.')).toBe('www.vkf.ch')
    expect(one('siehe www.vkf.ch, danach Rückzug')).toBe('www.vkf.ch')
    expect(one('siehe (www.vkf.ch)')).toBe('www.vkf.ch')
    expect(one('siehe «www.vkf.ch»')).toBe('www.vkf.ch')
  })

  it('…but keeps a bracket the address itself opened', () => {
    expect(linkParts('https://de.wikipedia.org/wiki/Nirvana_(Band).', vocab).find((p) => p.kind === 'url')?.text)
      .toBe('https://de.wikipedia.org/wiki/Nirvana_(Band)')
  })

  it('ignores a scheme with nothing behind it — somebody half-way through typing', () => {
    expect(linkRanges('Adresse folgt: https://.', vocab)).toEqual([])
  })

  it('⚠️ wins against the vocabulary — a Fahrzeug «TLF» must not bold up mid-link', () => {
    const parts = linkParts('Plan unter https://example.com/TLF/plan', vocab)
    expect(parts.filter((p) => p.kind).map((p) => p.kind)).toEqual(['url'])
  })

  // The other two spellings an address is written in — added 04.09. after the printed Rapport
  // carried both as dead prose.
  describe('e-mail and the bare domain', () => {
    const one = (text: string) => linkParts(text, vocab).find((p) => p.kind === 'url')

    it('anchors an e-mail address as mailto:', () => {
      expect(one('Rückfragen an einsatz@feuerwehr-oberwil.ch')).toMatchObject({
        text: 'einsatz@feuerwehr-oberwil.ch', href: 'mailto:einsatz@feuerwehr-oberwil.ch',
      })
    })

    it('anchors a bare domain, with and without a path', () => {
      expect(one('Merkblatt auf vkf.ch')).toMatchObject({ text: 'vkf.ch', href: 'https://vkf.ch' })
      expect(one('siehe vkf.ch/merkblatt/1.')).toMatchObject({
        text: 'vkf.ch/merkblatt/1', href: 'https://vkf.ch/merkblatt/1',
      })
    })

    it('⚠️ claims the domain ONCE — not a second time inside a URL or an address', () => {
      const kinds = (t: string) => linkParts(t, vocab).filter((p) => p.kind === 'url')
      expect(kinds('Plan unter https://vkf.ch/a').map((p) => p.text)).toEqual(['https://vkf.ch/a'])
      expect(kinds('Mail an a@vkf.ch').map((p) => p.text)).toEqual(['a@vkf.ch'])
    })

    it('⚠️ swallows nothing that merely has a dot in it', () => {
      const nothing = [
        'Sicherungstrupp z.B. am Verteiler',
        'Version 1.2.3 aufgespielt',
        'Ereignis vom 01.09.2026',
        'Datei Lageplan.pdf abgelegt',
        'Meldung an Meier.Anna weitergegeben',
      ]
      for (const text of nothing) {
        expect(linkParts(text, vocab).filter((p) => p.kind === 'url'), text).toEqual([])
      }
    })
  })
})

// Where a Meldung's callback number actually lands: in the sentence somebody typed. It is worth
// anchoring on the Rapport — and worth NOT guessing at, because a Verlauf is full of numbers that
// are not numbers to call.
describe('phone numbers', () => {
  const phones = (text: string) =>
    linkParts(text, vocab, { phone: true }).filter((p) => p.kind === 'phone')

  it('finds the shapes a Swiss number is written in, and normalises the href', () => {
    const cases: [string, string][] = [
      ['079 123 45 67', 'tel:0791234567'],
      ['+41 79 123 45 67', 'tel:+41791234567'],
      ['044 123 45 67', 'tel:0441234567'],
      ['079/123 45 67', 'tel:0791234567'],
      ['079.123.45.67', 'tel:0791234567'],
      ['079-123-45-67', 'tel:0791234567'],
      ['0791234567', 'tel:0791234567'],
    ]
    for (const [typed, href] of cases) {
      const hit = phones(`Melder ${typed}, wartet vor dem Haus`)
      expect(hit, typed).toHaveLength(1)
      // the printed text stays exactly as it was typed — the Rapport prints what was said
      expect(hit[0].text).toBe(typed)
      expect(hit[0].href).toBe(href)
    }
  })

  it('⚠️ swallows nothing that merely looks numeric', () => {
    const nothing = [
      'Rückzug 14:31, Wiederbelebung ab 14:31:20',
      'Flasche 250 bar, zweite 300 bar',
      'Leitung 3 ab Verteiler 2, Ltg-Nr 12',
      'Ereignis vom 01.09.2026, Nachkontrolle 04.09.2026',
      'Zählerstand 20260901123456 abgelesen',
    ]
    for (const text of nothing) expect(phones(text), text).toEqual([])
  })

  it('⚠️ leaves the digits inside an address alone — that link is already claimed', () => {
    const text = 'Meldung unter https://elz.ch/f/0791234567 abgelegt'
    const parts = linkParts(text, vocab, { phone: true }).filter((p) => p.kind)
    expect(parts.map((p) => p.kind)).toEqual(['url'])
  })

  it('⚠️ is not marked on screen — the Verlauf renders a number as prose', () => {
    expect(linkParts('Melder 079 123 45 67', vocab).some((p) => p.kind)).toBe(false)
  })

  it('anchors it for the PDF, underlined like an address', () => {
    expect(linkMarkup('Melder 079 123 45 67 vor dem Haus', vocab, (v) => v))
      .toBe('Melder <a href="tel:0791234567"><u>079 123 45 67</u></a> vor dem Haus')
  })
})

describe('linkParts', () => {
  it('splits into plain and marked stretches that rebuild the original exactly', () => {
    const text = 'TLF bringt Ölbinder'
    const parts = linkParts(text, vocab)
    expect(parts.map((p) => p.text).join('')).toBe(text)
    expect(parts.filter((p) => p.kind).map((p) => p.text)).toEqual(['TLF', 'Ölbinder'])
  })
})

describe('linkMarkup', () => {
  it('bolds the links for the PDF', () => {
    expect(linkMarkup('TLF bringt Ölbinder', vocab, (v) => v))
      .toBe('<b>TLF</b> bringt <b>Ölbinder</b>')
  })

  it('⚠️ escapes everything that is not our own markup — a typed «&» must not break the row', () => {
    expect(linkMarkup('TLF & Pio', vocab, (v) => v.replace(/&/g, '&amp;')))
      .toBe('<b>TLF</b> &amp; Pio')
  })

  it('anchors an address and underlines it — the Rapport has no colour to spend', () => {
    expect(linkMarkup('Merkblatt www.vkf.ch beachten', vocab, (v) => v))
      .toBe('Merkblatt <a href="https://www.vkf.ch"><u>www.vkf.ch</u></a> beachten')
  })

  it('⚠️ escapes the href too — one raw «&» between query parameters costs the whole page', () => {
    expect(linkMarkup('https://a.ch/x?a=1&b=2', vocab, (v) => v.replace(/&/g, '&amp;')))
      .toBe('<a href="https://a.ch/x?a=1&amp;b=2"><u>https://a.ch/x?a=1&amp;b=2</u></a>')
  })

  it('⚠️ says nothing at all when the row marked nothing — the backend escapes the text itself', () => {
    expect(linkMarkup('Kellerbrand bestätigt', vocab, (v) => v)).toBeUndefined()
  })
})

// A Verlauf full of surnames tells a reader who was talking only if they already know the Wehr.
// Six months later, or on a Nachbarwehr's copy of the Rapport, nobody does.
describe('the job after the name', () => {
  const withRoles: JournalLink[] = [
    { name: 'Widmer Céline', kind: 'person', id: 'p1', role: 'EL' },
    { name: 'Graf Stefan', kind: 'person', id: 'p2', role: 'Fahrer TLF' },
    { name: 'Meier Anna', kind: 'person', id: 'p3' },
  ]

  it('names the role after the person it belongs to', () => {
    const parts = linkParts('Rückmeldung an ELZ durch Widmer Céline', withRoles)
    expect(parts.find((p) => p.kind)?.role).toBe('EL')
  })

  it('says it ONCE per entry — a row that repeats itself reads as a bug', () => {
    const parts = linkParts('Widmer Céline meldet, Widmer Céline übernimmt', withRoles)
    const marked = parts.filter((p) => p.kind)
    expect(marked).toHaveLength(2)
    expect(marked[0].role).toBe('EL')
    expect(marked[1].role).toBeUndefined()
  })

  it('leaves somebody without a job exactly as they were', () => {
    expect(linkParts('Meier Anna meldet', withRoles).find((p) => p.kind)?.role).toBeUndefined()
  })

  it('prints the role in plain weight beside the bold name', () => {
    expect(linkMarkup('Graf Stefan meldet', withRoles, (x) => x))
      .toBe('<b>Graf Stefan</b> (Fahrer TLF) meldet')
  })
})

// ⚠️ Both directions of one fact: the person's entry prints «Widmer Céline (EL)», the post's
// entry prints «EL (Widmer Céline)» — so it does not matter which way round the sentence is
// written. And when nobody holds the post, «EL» is still what was said on the radio.
describe('journalVocabulary · the command posts', () => {
  const person = (id: string, displayName: string): Person => ({ id, displayName, active: true, updatedAt: '2026-08-17T20:00:00.000Z' })
  const present = (displayNameSnapshot: string, note?: string) =>
    ({ status: 'present' as const, displayNameSnapshot, note, intervals: [{ from: '2026-08-17T20:00:00.000Z' }] })

  const personnel = [person('p1', 'Widmer Céline'), person('p2', 'Meier Anna')]
  const attendance: AttendanceState = {
    p1: present('Widmer Céline', 'Einsatzleiter'),
    p2: present('Meier Anna'),
  }

  it('resolves EL to whoever holds it, in both directions', () => {
    const vocab = journalVocabulary(personnel, attendance)
    expect(vocab.find((l) => l.name === 'EL')).toMatchObject({ role: 'Widmer Céline', word: true })
    expect(vocab.find((l) => l.name === 'Widmer Céline')).toMatchObject({ role: 'EL' })
  })

  it('keeps the term when nobody holds the post — there is simply nobody to name yet', () => {
    const vocab = journalVocabulary(personnel, { p2: present('Meier Anna') })
    const el = vocab.find((l) => l.name === 'EL')
    expect(el).toBeTruthy()
    expect(el?.role).toBeUndefined()
    expect(linkParts('EL → Sanität', vocab).find((p) => p.kind)?.text).toBe('EL')
  })
})

/* ── Spelling help: the Funk abbreviations and the Geschosse (10.09.) ────────────────────────
 * Read off ten weeks of real prod Verlauf-Einträge, where every one of them was typed by hand and
 * completed by nothing — and where «1. OG» appears in six different spellings. */
describe('journalVocabulary · the shipped spelling help', () => {
  const vocab = journalVocabulary([], {})

  it('knows the abbreviations, and carries the long form as the chip\'s hint only', () => {
    const as = vocab.find((l) => l.name === 'AS')
    expect(as).toMatchObject({ kind: 'term', hint: 'Atemschutz', plain: true })
  })

  it('⚠️ names both readings of DL on ONE chip — the band dedupes by label', () => {
    // two entries would have meant the second reading was silently dropped and never read
    expect(vocab.filter((l) => l.name === 'DL').map((l) => l.hint))
      .toEqual(['Druckleitung / Drehleiter'])
  })

  it('knows where on the Schadenplatz something is', () => {
    expect(vocab.find((l) => l.name === '1. OG')).toMatchObject({ kind: 'term', plain: true })
  })

  it('⚠️ sorts LAST, so an abbreviation can never outrank somebody who is standing there', () => {
    const person: Person = { id: 'p1', displayName: 'Gfeller Sandra', active: true, updatedAt: '2026-09-10T06:00:00.000Z' }
    const withCrew = journalVocabulary([person], { p1: { status: 'present', displayNameSnapshot: 'Gfeller Sandra', intervals: [{ from: '2026-09-10T06:00:00.000Z' }] } })
    expect(withCrew.findIndex((l) => l.name === 'Gfeller Sandra'))
      .toBeLessThan(withCrew.findIndex((l) => l.name === 'GF'))
    // ⚠️ …and the list order alone does NOT achieve that, which is the trap this pair guards:
    // a prefix scores «1000 − length», so the two-letter «GF» beat every name until suggestLinks
    // was taught to sink `plain` first (10.09.). One typed «g» answered with abbreviations only.
    expect(suggestLinks('g', withCrew).map((l) => l.name)).toEqual(['Gfeller Sandra', 'GF'])
  })
})

describe('⚠️ spelling help COMPLETES but never MARKS', () => {
  // Marking is the app saying «this is a thing the Einsatz has a record of». «AS», «RWA» and
  // «1. OG» are none of those, and marked like the rest, one ordinary line came out with four
  // coloured terms in it — on screen and on paper. See JournalLink.plain.
  const vocab = journalVocabulary([], {})

  it('leaves an abbreviation and a Geschoss as plain text', () => {
    expect(linkRanges('Trupp prüft CO2 in UG, AS ausgerüstet, RWA zu', vocab)).toEqual([])
  })

  it('still marks the real vocabulary in the same sentence', () => {
    const withPerson: JournalLink[] = [...vocab, { name: 'Hager Hannes', kind: 'person' }]
    const text = 'Hager Hannes misst im 1. OG mit AS'
    const r = linkRanges(text, withPerson)
    expect(r.map((x) => text.slice(x.start, x.end))).toEqual(['Hager Hannes'])
  })
})

/* ── The Trupps of this Einsatz are words too (04.09.) ───────────────────────────────────────
 * The vocabulary knew the Mannschaft, the Mittel, the Partnerorganisationen, die Fahrzeuge and
 * the Alarmgruppen — and not the thing half the Verlauf is about. */
describe('journalVocabulary · the Trupps', () => {
  const person = (id: string, displayName: string): Person => ({ id, displayName, active: true, updatedAt: '2026-09-04T06:00:00.000Z' })
  const present = (displayNameSnapshot: string, note?: string) =>
    ({ status: 'present' as const, displayNameSnapshot, note, intervals: [{ from: '2026-09-04T06:00:00.000Z' }] })
  const trupp = (over: Partial<Trupp>): Trupp => ({
    id: 't1', name: 'Meier Anna', entryPressureBar: 300, entryTime: '2026-09-04T06:10:00.000Z',
    lastContactTime: '2026-09-04T06:10:00.000Z', status: 'aktiv', ...over,
  })
  const personnel = [person('p1', 'Meier Anna'), person('p2', 'Müller Hans')]
  const attendance: AttendanceState = { p1: present('Meier Anna', 'AS-GF'), p2: present('Müller Hans', 'AS') }
  const vocabOf = (trupps: Trupp[]) => journalVocabulary(personnel, attendance, undefined, trupps)

  it('offers each Trupp as «Trupp <Gruppenführer>», carrying his Funktion', () => {
    expect(vocabOf([trupp({})]).find((l) => l.kind === 'trupp'))
      .toMatchObject({ name: 'Trupp Meier Anna', present: true, role: 'AS-GF' })
  })

  // ⚠️ The whole reason the word is part of the term: bare, it would be the leader's own name,
  // which the vocabulary already carries as a person.
  it('marks the Trupp on the long form and the person on the short one, word-bounded', () => {
    const vocab = vocabOf([trupp({})])
    expect(linkParts('Trupp Meier Anna vor', vocab).filter((p) => p.kind))
      .toMatchObject([{ text: 'Trupp Meier Anna', kind: 'trupp' }])
    expect(linkParts('Meier Anna meldet', vocab).filter((p) => p.kind))
      .toMatchObject([{ text: 'Meier Anna', kind: 'person' }])
    // …and not inside a longer word: «Trupps» is prose, «Truppführer» is a rank
    expect(linkParts('Alle Truppführer melden', vocab).some((p) => p.kind === 'trupp')).toBe(false)
  })

  it('prints the Trupp in bold on the Rapport, with its Gruppenführer named once', () => {
    expect(linkMarkup('Trupp Meier Anna / Müller Hans angemeldet', vocabOf([trupp({})]), (x) => x))
      .toBe('<b>Trupp Meier Anna</b> (AS-GF) / <b>Müller Hans</b> (AS) angemeldet')
  })

  /* ⚠️ A Trupp that has come out, or been taken off the board, KEEPS its word: the rows written
   * while it was working still name it, and a term that stopped being marked halfway through
   * would leave the printed Rapport marking one half of the Einsatz and not the other. Only the
   * ordering knows the difference (`present` breaks a tie in the composer's suggestions). */
  it('keeps naming a Trupp that is raus or removed, and only ranks it lower', () => {
    const done = vocabOf([trupp({ status: 'raus', exitTime: '2026-09-04T07:00:00.000Z' })])
    expect(done.find((l) => l.kind === 'trupp')).toMatchObject({ name: 'Trupp Meier Anna', present: false })
    expect(linkParts('Trupp Meier Anna draussen', done).filter((p) => p.kind))
      .toMatchObject([{ text: 'Trupp Meier Anna', kind: 'trupp' }])
    const gone = vocabOf([trupp({ removedAt: '2026-09-04T07:05:00.000Z' })])
    expect(gone.find((l) => l.kind === 'trupp')).toMatchObject({ present: false })
  })

  it('offers one chip for a Trupp that was registered twice under the same Gruppenführer', () => {
    const vocab = vocabOf([trupp({ id: 't1', status: 'raus' }), trupp({ id: 't2' })])
    expect(vocab.filter((l) => l.kind === 'trupp')).toHaveLength(1)
  })

  /* ── «(Trupp)» says nothing here (04.09., Manuel's Rapport) ─────────────────────────────────
   * On the Anwesenheitsliste those words earn their place — they tell an AdF who was in a Trupp
   * from one who stayed at the Magazin. In a Verlauf row about a Trupp they cannot: «Trupp
   * Brunner Thomas (Trupp) / Müller Hans (Trupp)» says the same word three times. What is still
   * worth printing is who LED it, so «Trupp-GF» is trimmed to the bare badge. Display only — the
   * Anwesenheit and its print keep the whole note. */
  it('drops the «Trupp» Funktion from the row and shortens «Trupp-GF» to «GF»', () => {
    const plain: AttendanceState = { p1: present('Meier Anna', 'Trupp-GF'), p2: present('Müller Hans', 'Trupp') }
    const vocab = journalVocabulary(personnel, plain, undefined, [trupp({ kind: 'einfach' })])
    expect(linkMarkup('Trupp Meier Anna / Müller Hans eingerückt', vocab, (x) => x))
      .toBe('<b>Trupp Meier Anna</b> (GF) / <b>Müller Hans</b> eingerückt')
  })

  it('leaves the Atemschutz Funktionen whole — «(AS)» beside a name is news', () => {
    const vocab = journalVocabulary(personnel, attendance, undefined, [trupp({})])
    expect(linkMarkup('Meier Anna und Müller Hans', vocab, (x) => x))
      .toBe('<b>Meier Anna</b> (AS-GF) und <b>Müller Hans</b> (AS)')
  })

  it('keeps the rest of a Funktion list when the Trupp part is dropped', () => {
    const both: AttendanceState = { p1: present('Meier Anna', 'Fahrer PIO, Trupp') }
    const vocab = journalVocabulary(personnel, both, undefined, [])
    expect(linkMarkup('Meier Anna fährt', vocab, (x) => x)).toBe('<b>Meier Anna</b> (Fahrer PIO) fährt')
  })

  /* ── On PAPER a crew row marks its Gruppenführer and nobody else (04.09., Feldtest Manuel) ──
   * «Trupp Brunner (AS-GF) / Müller (AS) / Schmid (Stv. Einsatzleiter, AS)» says about each
   * person what the row already says about all of them, in a column with no width to spare. The
   * screen keeps every suffix: there the names are tappable people. */
  it('prints only the Gruppenführer’s badge on a row that enumerates a crew', () => {
    const crew: AttendanceState = {
      p1: present('Meier Anna', 'AS-GF'),
      p2: present('Müller Hans', 'Stv. Einsatzleiter, AS'),
    }
    const vocab = journalVocabulary(personnel, crew, undefined, [trupp({})])
    expect(linkMarkup('Trupp Meier Anna / Müller Hans: Eintritt', vocab, (x) => x, { crewRow: true }))
      .toBe('<b>Trupp Meier Anna</b> (GF) / <b>Müller Hans</b>: Eintritt')
  })

  /* ── The reported bug (11.09.): «(GF)» only on SOME Trupp rows ──────────────────────────────
   * One Rapport carried «Trupp Müller Hans (GF) / Meier Anna: Eintritt» and, further down,
   * «Trupp Keller Laura / Frei Nina: Druck 280 bar» — the same kind of row, one badged and one
   * not. The badge was read off the Anwesenheits-Bemerkung alone, so a Gruppenführer whose
   * Funktion nobody ever typed (a Gast, a Nachbarwehr) lost it, on every row about his crew.
   *
   * The position is the record: a crew is written leader-first (lib/atemschutz · truppLogName),
   * so the FIRST name marked on a crew row is who led that Trupp at that moment — which is also
   * why the fix is here, at display time, and reaches every row already stored. */
  it('badges the Gruppenführer on EVERY crew row, Funktion or not — the first name is who led it', () => {
    // nobody's Funktion was ever recorded: the old rule had nothing to read
    const nameless: AttendanceState = { p1: present('Meier Anna'), p2: present('Müller Hans') }
    const vocab = journalVocabulary(personnel, nameless, undefined, [trupp({})])
    expect(linkMarkup('Trupp Meier Anna / Müller Hans: Druck 280 bar', vocab, (x) => x, { crewRow: true }))
      .toBe('<b>Trupp Meier Anna</b> (GF) / <b>Müller Hans</b>: Druck 280 bar')
  })

  it('leaves the same row alone off the crew path — the screen keeps every Funktion', () => {
    const crew: AttendanceState = { p1: present('Meier Anna', 'AS-GF'), p2: present('Müller Hans', 'AS') }
    const vocab = journalVocabulary(personnel, crew, undefined, [trupp({})])
    expect(linkMarkup('Trupp Meier Anna / Müller Hans: Eintritt', vocab, (x) => x))
      .toBe('<b>Trupp Meier Anna</b> (AS-GF) / <b>Müller Hans</b> (AS): Eintritt')
  })

  it('finds the Gruppenführer whatever else he is doing, and whatever Art his Trupp is', () => {
    const plain: AttendanceState = { p1: present('Meier Anna', 'Trupp-GF'), p2: present('Müller Hans', 'AS-GF, Fahrer PIO') }
    const vocab = journalVocabulary(personnel, plain, undefined, [trupp({ kind: 'einfach' })])
    expect(linkMarkup('Meier Anna und Müller Hans', vocab, (x) => x, { crewRow: true }))
      .toBe('<b>Meier Anna</b> (GF) und <b>Müller Hans</b> (GF)')
  })

  /* ── Trupp N (12.09., docs/trupp-naming.md §4) ──────────────────────────────────────────────
   * The number is the term; the crew behind it is marked as the people they are. The legacy
   * «Trupp Meier Anna» stays in the vocabulary for the rows written before the number existed. */
  it('offers a numbered Trupp as «Trupp 1» with the Gruppenführer as the chip’s hint — and keeps the old term', () => {
    const vocab = vocabOf([trupp({ no: 1 })]).filter((l) => l.kind === 'trupp')
    expect(vocab).toMatchObject([
      { name: 'Trupp 1', present: true, hint: 'Meier Anna' },
      { name: 'Trupp Meier Anna', present: true, role: 'AS-GF' },
    ])
    expect(vocab[0].role).toBeUndefined()
  })

  it('marks «Trupp 1» whole-word — not inside «Trupp 10» — and the crew as people', () => {
    const vocab = vocabOf([trupp({ no: 1 }), trupp({ id: 't10', no: 10, name: 'Müller Hans' })])
    expect(linkParts('Trupp 1 (Meier Anna / Müller Hans): Eintritt', vocab).filter((p) => p.kind))
      .toMatchObject([{ text: 'Trupp 1', kind: 'trupp' }, { text: 'Meier Anna', kind: 'person' }, { text: 'Müller Hans', kind: 'person' }])
    expect(linkParts('Trupp 10 (Müller Hans): Farbe geändert', vocab).filter((p) => p.kind))
      .toMatchObject([{ text: 'Trupp 10', kind: 'trupp' }, { text: 'Müller Hans', kind: 'person' }])
  })

  it('badges the first PERSON as Gruppenführer on a numbered crew row — the term is not a name', () => {
    const nameless: AttendanceState = { p1: present('Meier Anna'), p2: present('Müller Hans') }
    const vocab = journalVocabulary(personnel, nameless, undefined, [trupp({ no: 1 })])
    expect(linkMarkup('Trupp 1 (Meier Anna / Müller Hans): Eintritt', vocab, (x) => x, { crewRow: true }))
      .toBe('<b>Trupp 1</b> (<b>Meier Anna</b> (GF) / <b>Müller Hans</b>): Eintritt')
  })

  it('says nothing when the Einsatz has no Trupps — and nothing about a nameless one', () => {
    expect(journalVocabulary(personnel, attendance).some((l) => l.kind === 'trupp')).toBe(false)
    expect(vocabOf([trupp({ name: '  ' })]).some((l) => l.kind === 'trupp')).toBe(false)
  })
})

/* ⚠️ The reported bug (05.09.): `truppOf` carries the Trupp's bare NAME, which IS its
 * Gruppenführer's own name (types · Trupp.name) — so on the GF's OWN suggestion chip the hint
 * used to repeat the name it already sits beside verbatim: a chip reading «Stich Markus ·
 * Stich Markus». */
describe('journalVocabulary · the crew hint on a person chip', () => {
  const person = (id: string, displayName: string): Person => ({ id, displayName, active: true, updatedAt: '2026-09-04T06:00:00.000Z' })
  const present = (displayNameSnapshot: string) =>
    ({ status: 'present' as const, displayNameSnapshot, intervals: [{ from: '2026-09-04T06:00:00.000Z' }] })
  const personnel = [person('p1', 'Stich Markus'), person('p2', 'Müller Hans')]
  const attendance: AttendanceState = { p1: present('Stich Markus'), p2: present('Müller Hans') }
  // Both members of «Trupp Stich Markus» map to the SAME bare string — its GF's own name.
  const truppOf = new Map([['p1', 'Stich Markus'], ['p2', 'Stich Markus']])

  it('suppresses the hint on the Gruppenführer’s own chip — it would only repeat the name', () => {
    const vocab = journalVocabulary(personnel, attendance, truppOf)
    expect(vocab.find((l) => l.id === 'p1')).toMatchObject({ name: 'Stich Markus', hint: undefined })
  })

  it('words everybody else’s hint through the same «Trupp …» term the Trupp chip itself uses', () => {
    const vocab = journalVocabulary(personnel, attendance, truppOf)
    expect(vocab.find((l) => l.id === 'p2')).toMatchObject({ name: 'Müller Hans', hint: 'Trupp Stich Markus' })
  })
})

// ⚠️ A handover leaves the previous EL's Bemerkung standing (the app warns, it does not overwrite
// what somebody wrote). Without a time the answer came out of the roster sort, so the journal could
// keep naming the person who handed over an hour ago.
describe('journalVocabulary · who holds the post NOW', () => {
  const person = (id: string, displayName: string): Person =>
    ({ id, displayName, active: true, updatedAt: '2026-08-18T20:00:00.000Z' })
  const el = (displayNameSnapshot: string, noteAt?: string) =>
    ({ status: 'present' as const, displayNameSnapshot, note: 'Einsatzleiter', noteAt, intervals: [{ from: '2026-08-18T20:00:00.000Z' }] })

  it('names the one who took it on last', () => {
    const vocab = journalVocabulary(
      [person('p1', 'Aebi Anna'), person('p2', 'Zünd Beat')],
      { p1: el('Aebi Anna', '2026-08-18T20:10:00.000Z'), p2: el('Zünd Beat', '2026-08-18T21:30:00.000Z') },
    )
    expect(vocab.find((l) => l.name === 'EL')?.role).toBe('Zünd Beat')
  })

  it('sorts an entry with no stamp last — those are the old ones', () => {
    const vocab = journalVocabulary(
      [person('p1', 'Aebi Anna'), person('p2', 'Zünd Beat')],
      { p1: el('Aebi Anna'), p2: el('Zünd Beat', '2026-08-18T21:30:00.000Z') },
    )
    expect(vocab.find((l) => l.name === 'EL')?.role).toBe('Zünd Beat')
  })
})

// Accepting a chip used to end the offer — the term was inserted and the row went quiet until the
// next fragment matched again. `suggestNext` answers the same moment the «→» answers: what has
// stood beside this term before, on THIS Einsatz.
describe('suggestNext · what usually comes next', () => {
  const NEXT_VOCAB: JournalLink[] = [
    { name: 'Meier Anna', kind: 'person' },
    { name: 'TLF', kind: 'vehicle' },
    { name: 'Polizei', kind: 'partner' },
  ]
  const PHRASES = ['Feuer aus', 'Brand unter Kontrolle']
  const row = (text: string): TimelineEvent => ({ id: `e${text.length}${text}`, t: '20:10', icon: 'note', text })
  const next = (text: string, timeline: TimelineEvent[], limit?: number) =>
    suggestNext(text, { vocab: NEXT_VOCAB, phrases: PHRASES, timeline, limit })

  const TIMELINE = [
    row('Meier Anna meldet Feuer aus'),
    row('Meier Anna: Feuer aus bestätigt'),
    row('Meier Anna und TLF vor Ort'),
    row('TLF unterwegs'), // says nothing about the anchor — no evidence either way
  ]

  it('offers what this Einsatz has written beside the term, most-seen first', () => {
    expect(next('Meier Anna ', TIMELINE).map((c) => c.label)).toEqual(['Feuer aus', 'TLF'])
  })

  // ⚠️ The whole rule: evidence, never a list of what a sentence «should» say. A fresh Einsatz
  // offers nothing at all and the row stays exactly as quiet as it is today.
  it('offers nothing while the record holds no evidence', () => {
    expect(next('Meier Anna ', [row('TLF unterwegs')])).toEqual([])
  })

  it('does not turn an earlier term into a continuation', () => {
    expect(next('Feuer aus', TIMELINE)).toEqual([])
    expect(next('Feuer aus', [row('Feuer aus, Polizei informiert')]).map((c) => c.label)).toEqual(['Polizei'])
  })

  it('keeps the anchor after an arrow and learns that direction only', () => {
    const timeline = [row('Meier Anna → Polizei: TLF unterwegs'), row('Meier Anna ← TLF: Feuer aus')]
    expect(next('Meier Anna → ', timeline).map((c) => c.label)).toEqual(['Polizei'])
    expect(next('Meier Anna ← ', timeline).map((c) => c.label)).toEqual(['TLF'])
  })

  it('keeps punctuation inside known recipients and distinguishes nested role names', () => {
    const vocab: JournalLink[] = [{ name: 'EL', kind: 'person' }, { name: 'Stv. EL', kind: 'person' }, ...NEXT_VOCAB]
    const timeline = [row('EL → Stv. EL: Auftrag'), row('Stv. EL → Polizei: Auftrag')]
    expect(suggestNext('EL → ', { vocab, phrases: [], timeline }).map((c) => c.label)).toEqual(['Stv. EL'])
  })

  it('counts the next term, not everything later in the row or another sentence', () => {
    const timeline = [row('Meier Anna meldet Polizei vor Ort, TLF unterwegs'), row('Meier Anna wartet. TLF unterwegs')]
    expect(next('Meier Anna ', timeline).map((c) => c.label)).toEqual(['Polizei'])
  })

  // the sentence has to END on the term: mid-word the fragment has better answers (names,
  // Textbausteine), and further in it would be a chip that never goes away
  it('says nothing while the sentence has moved on', () => {
    expect(next('Meier Anna meldet aus dem 2. OG', TIMELINE)).toEqual([])
  })

  it('never offers a word the sentence already carries', () => {
    expect(next('TLF und Meier Anna ', TIMELINE).map((c) => c.label)).toEqual(['Feuer aus'])
  })

  // the same word-boundary rule the marking follows — «Polizei» is not in «Kantonspolizei»
  it('counts whole words only', () => {
    const timeline = [row('Meier Anna: Kantonspolizei aufgeboten')]
    expect(next('Meier Anna ', timeline)).toEqual([])
  })

  it('keeps the band short', () => {
    expect(next('Meier Anna ', TIMELINE, 1).map((c) => c.label)).toEqual(['Feuer aus'])
  })

  // a term leaves the caret ready for the next word; a Textbaustein ends the clause
  it('inserts a term with its trailing space and a Textbaustein without one', () => {
    const hits = next('Meier Anna ', TIMELINE)
    expect(hits.find((c) => c.source === 'term')?.insert).toBe('TLF ')
    expect(hits.find((c) => c.source === 'phrase')?.insert).toBe('Feuer aus')
  })

  it('marks a term with its kind, so the chip wears the tint the name suggestions wear', () => {
    expect(next('Feuer aus, Meier Anna ', TIMELINE).map((c) => c.kind)).toEqual(['vehicle'])
  })

  it('is silent on an empty field', () => {
    expect(next('', TIMELINE)).toEqual([])
  })
})

// A merge renumbered a Trupp (docs/trupp-naming.md §7): its early rows say «Trupp 1», which
// another crew holds now. A row ABOUT the Trupp (subjectId) links that «Trupp 1» to it by id.
describe('journal marks — a renumbered Trupp is linked by id, not by number', () => {
  const trupps = [
    { id: 'keeper', no: 1, name: 'Keller Andreas', members: [], status: 'angemeldet' },
    { id: 'moved', no: 3, formerNos: [1], name: 'Meier Anna', members: [], status: 'angemeldet' },
  ] as unknown as Trupp[]
  const vocab = journalVocabulary([], {}, undefined, trupps)
  const text = 'Trupp 1 (Meier Anna): angemeldet'

  it('in a row about the renumbered Trupp, «Trupp 1» is THAT Trupp and says what it is called now', () => {
    const [mark] = linkParts(text, vocab, { subjectId: 'moved' }).filter((p) => p.kind === 'trupp')
    expect(mark).toMatchObject({ text: 'Trupp 1', truppId: 'moved', hint: 'Trupp 3 · Meier Anna' })
  })

  it('anywhere else «Trupp 1» is whoever holds 1 now', () => {
    const [mark] = linkParts(text, vocab).filter((p) => p.kind === 'trupp')
    expect(mark).toMatchObject({ text: 'Trupp 1', truppId: 'keeper' })
    expect(mark.hint).toBeUndefined()
    const [other] = linkParts(text, vocab, { subjectId: 'keeper' }).filter((p) => p.kind === 'trupp')
    expect(other.truppId).toBe('keeper')
  })

  it('a former number never completes — typing «Trupp 1» today means today\'s Trupp 1', () => {
    const offered = suggestLinks('Trupp 1', vocab).filter((l) => l.kind === 'trupp')
    expect(offered.every((l) => !l.former)).toBe(true)
    expect(offered.map((l) => l.truppId)).not.toContain('moved')
  })
})

// The needle list is prepared once per vocabulary array and subject (needlesFor): a row about one
// Trupp must not leave its order behind for the next row about another, or none.
describe('journal marks — one vocabulary, rows about different Trupps in turn', () => {
  const trupps = [
    { id: 'keeper', no: 1, name: 'Keller Andreas', members: [], status: 'angemeldet' },
    { id: 'moved', no: 3, formerNos: [1], name: 'Meier Anna', members: [], status: 'angemeldet' },
  ] as unknown as Trupp[]
  const vocab = journalVocabulary([], {}, undefined, trupps)
  const truppOf = (subjectId?: string) =>
    linkParts('Trupp 1: Kontakt', vocab, { subjectId }).find((p) => p.kind === 'trupp')?.truppId

  it('every row gets its own subject\'s marking, whatever row came before', () => {
    expect([truppOf('moved'), truppOf(), truppOf('keeper'), truppOf('moved'), truppOf('a-person-id'), truppOf('moved')])
      .toEqual(['moved', 'keeper', 'keeper', 'moved', 'keeper', 'moved'])
  })
})

describe('keepVocabulary', () => {
  const trupps = [{ id: 't1', no: 1, name: 'Keller Andreas', members: [], status: 'angemeldet', pressure: 300 }] as unknown as Trupp[]
  const build = (ts: Trupp[]) => keepVocabulary(journalVocabulary([], {}, undefined, ts))

  it('keeps the previous array when a Trupp changed but no word did (a Kontakt, a Druck)', () => {
    const before = build(trupps)
    expect(build([{ ...trupps[0], pressure: 240 } as Trupp])).toBe(before)
  })

  it('hands the new array on when a word changed', () => {
    const before = build(trupps)
    const after = build([{ ...trupps[0], no: 2 } as Trupp])
    expect(after).not.toBe(before)
    expect(after.some((l) => l.name.endsWith('2'))).toBe(true)
  })
})
