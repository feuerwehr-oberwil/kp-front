// German copy · shared words: dialogs, delete/remove, undo/redo, search.
// One slice of the canonical `de` catalogue, assembled in ../de.ts — read the rules at the
// top of that file before adding or renaming a key here.

import type { UndoDomain } from '../../../lib/undoTimeline'

export const commonCopy = {
  baseMap: 'Basiskarte',
  // floor (Geschoss) short labels — shared by the Plan floor-stack and the report plan labels.
  // ground floor is a literal; upper/basement carry the number via {n}.
  floor: { eg: 'EG', og: '{n}. OG', ug: '{n}. UG', ogShort: 'OG', ugShort: 'UG' },
  // hose-count hint for the Messpfeil label (lib/geo · hoseLengthHint), e.g. "~5 Schläuche"
  hoseHint: '~{n} Schläuche',
  symbolSearchPlaceholder: 'Suchen …',
  closeDialog: 'Schliessen',
  // the phone's settings, when a permission was refused (lib/native)
  openSettings: 'Einstellungen öffnen',
  sheetGrip: 'Detailhöhe anpassen',
  edit: 'Bearbeiten',
  primarySymbol: { id: 'symbol', icon: 'plus-bold', label: 'Symbol' },
  done: 'Fertig',
  cancel: 'Abbrechen',
  // shared «Übung» marker — switcher, dropdown rows, Alle Einsätze (is_exercise incidents)
  exerciseBadge: 'Übung',
  /** …its one-letter form for the phone's Einsatz pill, where the street needs the width (the
   *  full word stays the badge's title and part of the pill's accessible name) */
  exerciseInitial: 'Ü',
  keepPlacing: 'Mehrere platzieren',
  delete: 'Löschen',
  /** ⚠️ The ONE word for taking a tactical object (Symbol, Notiz, Form, Linie, Fläche,
   *  Absperrkreis, Truppmarker) off the picture — its panel's button, its confirm and its Verlauf
   *  row («… entfernt»), since 25.09.2026. «gelöscht» now means only an extinguished Feuer
   *  (objectDone); «Löschen» stays for records that are not on the picture (views, checklists). */
  remove: 'Entfernen',
  undo: 'Rückgängig',
  // ⚠️ «Wiederherstellen», nicht «Wiederholen» (11.09.): «wiederholen» heisst, die Aktion NOCH
  // EINMAL auszuführen – im Verlauf stand hintereinander «Druck 280 bar rückgängig gemacht» und
  // «Druck 280 bar wiederholt», was wie zwei Meldungen desselben Trupps aussieht statt wie eine
  // zurückgenommene und wieder hergestellte. Redo stellt den Stand von vorher wieder her.
  redo: 'Wiederherstellen',
  // ⚠️ Das ↶ im Kopf greift seit 08.09.2026 über ALLE Flächen (lib/undoTimeline), also muss es
  // sagen, was es zurücknimmt – sonst nimmt es auf der Karte etwas zurück, das zwei Tipps vorher
  // auf der Atemschutz-Tafel passiert ist, und niemand sieht es. Der Text steht in der
  // Halte-Blase (Versprechen) und blitzt beim Tippen an derselben Stelle auf (Bestätigung).
  undoNamed: 'Rückgängig: {action}',
  redoNamed: 'Wiederherstellen: {action}',
  // Der Schritt zeigte auf etwas, das es nicht mehr gibt (Fremdgerät hat es gelöscht, Merge hat
  // die Fläche ersetzt). Kein Fehler des Bedieners – darum ohne Knopf und ohne «fehlgeschlagen».
  undoLost: 'Nicht mehr rückgängig machbar',
  /** Die eine Lösch-Regel (13.11.2026, lib/removal): was ↶ zurückholt, geht sofort – ohne Toast
   *  (Owner-Wahl 28, 17.11.2026); der ↶ nennt den Schritt, «TLF entfernt». Der Satz ist die
   *  Verlauf-Zeile der Entfernung; eine Notiz heisst «Notiz» (ihr Text wäre der Satz), und die
   *  Leitungen, die an ihr hingen, werden gezählt. */
  removedToast: {
    note: 'Notiz entfernt',
    freed: '{what}, {n} Leitungen gelöst',
    freedOne: '{what}, 1 Leitung gelöst',
    /** Hängen Leitungen an einem Symbol, fragt eine Karte zuerst (Owner 14.11.2026): «TLF hat 2
     *  Leitungen» – [Nur Symbol] [Mit Leitungen] [Abbrechen]. Beide Antworten sind EIN ↶-Schritt. */
    joinedTitle: '{what} hat {n} Leitungen',
    joinedTitleOne: '{what} hat 1 Leitung',
    joinedOnly: 'Nur Symbol',
    joinedOnlyGroup: 'Nur Auswahl',
    joinedWith: 'Mit Leitungen',
    withLines: '{what} und {n} Leitungen entfernt',
    withLine: '{what} und 1 Leitung entfernt',
    /** wie die Karte eine Auswahl nennt – im Titel «Auswahl hat …», im Satz «3 Objekte und …» */
    group: 'Auswahl',
    groupN: '{n} Objekte',
    noteWhat: 'Notiz',
  },
  /** Womit «Rückgängig: …» weitergeht, wenn die Fläche selbst die Aktion nicht benennt. Die
   *  Atemschutz-Tafel, Mittel und die Checklisten benennen sie (dieselbe Zeile, die der Verlauf
   *  bekommen hat); Karte und Plan führen ein Dokument, das viele kleine Schritte kennt. */
  undoDomains: {
    /** Die Passung eines Plans wurde korrigiert — ein Schritt für alle neu verorteten Objekte. */
    reference: 'Verknüpfung angepasst',
    /** ⚠️ Dieselbe Rückverortung, aber NIEMAND hat die Referenz angefasst: die App hat das
     *  Blatt vermessen und dieselben Passpunkte in der richtigen Form neu gelöst. Der Verlauf
     *  behauptet keine Handlung, die niemand ausgeführt hat — und ein ↶ hat zu benennen, was
     *  es zurücknimmt. */
    blattform: 'Blattform gemessen',
    karte: 'Änderung auf der Karte',
    plan: 'Änderung auf «{plan}»',
    anwesenheit: 'Anwesenheit',
    mittel: 'Material',
    checkliste: 'Checkliste',
    gebaeude: 'Gebäude',
    /** Der Einsatzrapport – eine getippte Angabe, eine Rettung, eine Partnerorganisation. */
    rapport: 'Rapport',
    zeitplan: 'Zeitplan',
    ansicht: 'Ansicht',
  },
  /** ⚠️ Die FLÄCHE, auf der ein Schritt passiert ist — steht vor der Aktion in «Rückgängig: …»,
   *  wo die Aktion sie nicht schon selbst nennt (lib/undoTimeline · undoCaption). Seit ein Merge
   *  nur noch einzelne Schritte fallen lässt (25.09.2026), kann das ↶ nach einem fremden Speichern
   *  auf eine ältere Aktion einer ANDEREN Fläche zeigen; ohne Fläche nimmt der zweite Tipp, der
   *  der Karte galt, eine Trupp-Änderung zurück. */
  undoSurfaces: {
    karte: 'Karte',
    plan: 'Plan',
    trupps: 'Trupps',
    anwesenheit: 'Anwesenheit',
    mittel: 'Material',
    checkliste: 'Checklisten',
    gebaeude: 'Gebäude',
    rapport: 'Rapport',
    zeitplan: 'Zeitplan',
    ansicht: 'Karte',
    pendenz: 'Verlauf',
  } satisfies Record<UndoDomain, string>,
  /** Ein anderes Gerät hat geändert, was der OBERSTE Schritt zurückgenommen hätte: der Schritt
   *  fällt weg, und das ↶ zeigt jetzt auf etwas Älteres. Einmal sagen, statt still umzubenennen.
   *  `{what}` aus `undoDroppedWhat`. */
  undoTopDropped: 'Letzter Schritt nicht mehr rückgängig machbar – ein anderes Gerät hat {what} geändert',
  undoDroppedWhat: {
    karte: 'die Karte',
    plan: 'den Plan',
    trupps: 'den Trupp',
    anwesenheit: 'die Anwesenheit',
    mittel: 'das Material',
    checkliste: 'die Checkliste',
    gebaeude: 'das Gebäude',
    rapport: 'den Rapport',
    zeitplan: 'den Zeitplan',
    ansicht: 'die Ansichten',
    pendenz: 'die Pendenz',
  } satisfies Record<UndoDomain, string>,
  play: 'Abspielen',
  // The ✕ that EMPTIES a field (29.09.2026): «leeren», never «löschen» — «löschen» is the delete
  // verb (records are «gelöscht», removalWords.test), and this ✕ deletes nothing. ONE key for the
  // bare word and one for the search; the four «Suche löschen» copies (help/anwesenheit/mittel/top) are gone.
  clear: 'Leeren',
  clearSearch: 'Suche leeren',
  // THE «no hits» line (29.09.2026) — says what was searched; a list keeps a noun of its own only
  // where the noun helps («Kein Trupp gefunden»). Drawn as `.no-hits` (13-incident.css).
  noHits: 'Keine Treffer für «{q}».',
  /** «Mehrere platzieren» as a dock tile's word (ToolDock · short, round 15.11.2026 r2): the long
   *  form does not fit a tile and stays its title / aria-label */
  keepPlacingShort: 'Mehrere',
  // …and THE line while only a FILTER narrows a list and nothing is typed (duck sweep LISTS.4,
  // 17.11.2026 – «Keine Treffer für «».» read as a broken app). The list adds its way out.
  filterNoHits: 'Keine Einträge in dieser Auswahl.',
  // THE strip under a narrowed or re-sorted list (components/FilterStrip, button sweep HEADS.3,
  // 17.11.2026): «Gefiltert: Of · 6 von 22 · Alle zeigen» – the Verlauf's, on every list
  filterStrip: {
    filtered: 'Gefiltert:',
    sorted: 'Sortiert:',
    count: '{n} von {m}',
    showAll: 'Alle zeigen',
  },
  /** Was ein Karten-Schritt mit EINEM Objekt tat – die Worte, die ↶ nennt, wo der Schreiber keine
   *  eigenen setzt (lib/undoStepWords; Owner-Pick UX-Journeys M·11, 25.11.2026: «Rückgängig:
   *  Änderung auf der Karte» nannte nichts). `saved` steht in der ↶-Blase, sobald der Server den
   *  Schritt hat (lib/undoFlash). */
  undoStep: {
    placed: '{name} gesetzt',
    removed: '{name} entfernt',
    moved: '{name} verschoben',
    changed: '{name} geändert',
    saved: 'gespeichert',
  },
  /** Was ein anderes Gerät auf der Karte tat, ein paar Sekunden lang (lib/remoteChanges): ab fünf
   *  Änderungen eine Zeile, `added` und `outside` am Rand, wo das Symbol nicht im Bild ist. Ein
   *  verschobenes heisst wie im ↶ (`undoStep.moved`). `device` ist der Name des Geräts. */
  remoteChanges: {
    many: '{n} Änderungen',
    manyBy: '{n} Änderungen · {device}',
    added: 'Neu: {name}',
    outside: 'ausserhalb der Karte',
  },
  // THE time of day as a value (lib/format · timeOfDay): «22:10 Uhr». A time of day ends on «Uhr»,
  // a duration never – «00:15» was read as the Einsatz clock's «5:00» (owner pick UX journeys
  // B2·43, 25.11.2026; docs/copy-and-wording.md). A template that frames the time itself says
  // «{t} Uhr» in its own words instead.
  timeOfDay: '{time} Uhr',
  // a backend role's display name (lib/format · roleLabel): the login tiles, the menus, /admin › Mitglieder
  roles: { viewer: 'Betrachter', editor: 'Bearbeiter', el: 'Einsatzleiter' },
} as const
