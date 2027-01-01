// German copy · the app shell: loading, modes, the nav rail, Trupp finden, the Ebenen panel.
// One slice of the canonical `de` catalogue, assembled in ../de.ts — read the rules at the
// top of that file before adding or renaming a key here.

export const shellCopy = {
  loading: 'Wird geladen …',
  loadingSubtitle: 'Karte & Symbolbibliothek werden geladen …',
  // ⚠️ «Trupps», nicht «Atemschutz» (04.09.). Die Fläche führt seit 03.09. BEIDE Arten Trupp — die
  // Atemschutztrupps oben, die Arbeitstrupps darunter (atemschutz.sectionPlain) —, und ein Bereich,
  // der «Atemschutz» heisst, sagt einem Verkehrstrupp, er gehöre nicht hierher. Der Schlüssel bleibt
  // `atemschutz`: er benennt die Route, nicht das Wort auf dem Schild. Die Taste bleibt ebenfalls
  // [[A]] (lib/hotkeys · SURFACE_KEY) — Tasten umzustellen kostet die Hand mehr als der Name ihr
  // bringt. Was «Atemschutzüberwachung» heisst, heisst weiterhin so: der gedruckte Abschnitt
  // (report.atemschutz), sein Haken (preflight.toggleAtemschutz) und die abgegebene Tafel
  // (atemschutz.title) — das sind Namen des Sicherheitsnachweises, nicht des Bereichs.
  modes: { map: 'Karte', plans: 'Plan', checklists: 'Checkliste', atemschutz: 'Trupps', anwesenheit: 'Anwesenheit', mittel: 'Material', rapport: 'Rapport' },
  // the left navigation rail (Karte · Pläne group · Checkliste · Trupps)
  // (no «Objekt wählen» any more: the rail is pure navigation, the object sits on the
  //  plan surface – see whiteboard.objectLabel)
  navRail: { map: 'Karte', plansGroup: 'Pläne', plansChoose: 'Plan wählen', pageGroup: 'Seite wählen', assign: 'Plan zuweisen', expand: 'Ausklappen', collapse: 'Einklappen', resize: 'Leiste anpassen', scrollMore: 'Weitere anzeigen',
    // the accessible name of the tool rail's view bar (ToolRail · Ebenen · Ansichten · zoom, tablet/laptop)
    viewBar: 'Ansicht' },
  // «Trupp finden» – the one place that answers «wo steht Trupp 2», across Karte UND Pläne.
  // Deliberately the same shape as «Welcher Trupp?»: a short list you tap, no surface of its own.
  truppFinder: {
    title: 'Trupp finden',
    // «oder Name»: the list searches the people in a Trupp too — the foot said so a second time until 29.09.2026
    placeholder: 'Trupp oder Name …',
    // shown INSTEAD of the list when nothing is placed anywhere — the honest answer, and it
    // says where a Trupp comes from rather than leaving an empty box
    empty: 'Noch kein Trupp auf Karte oder Plan.',
    emptyHint: 'Trupp unter «Trupps» oder mit dem Trupp-Werkzeug auf Karte oder Plan setzen.',
    // the row's own status word, when the Trupp board says the Trupp has come back out
    raus: 'raus',
    // the dock tile's word (ToolDock · short) – the title, which fits; fr/it need a shorter one
    titleShort: 'Trupp finden',
  },
  // What is on screen before anybody opens the «Funktionen & Hilfe» overlay; its own text is a part of
  // its own (../help.ts). `videos` is the menu row that opens the Lern-Clips site (lib/lernen).
  // `introFallback`: the first paragraph while the station has not written a helpIntro (/admin shows it).
  help: {
    menu: 'Funktionen & Hilfe',
    videos: 'Videoanleitungen',
    introFallback: 'KP Front ist die digitale Lage- und Einsatzführung deiner Feuerwehr: taktische Karte, Objektpläne, Atemschutzüberwachung und ein gemeinsames Verlaufsprotokoll – alles live auf mehreren Geräten gleichzeitig.',
  },
  panels: { layers: 'Ebenen', history: 'Verlauf' },
  // LayerPanel: the toggle aria-label appends one of these state words after the layer name
  layerPanel: {
    // Das Wort vor dem Auge: was mit dieser Ebene auf diesem Gerät ist
    rowState: { held: 'vom Gerät', loading: 'wird geladen', missing: 'fehlt' },
    stateVisible: 'sichtbar, ausblenden',
    stateHidden: 'ausgeblendet, einblenden',
    // Der Regler unter einer eingeblendeten Ebene – im Screenreader hinter dem Ebenennamen,
    // damit «Deckkraft» sagt, wovon.
    opacity: 'Deckkraft',
    // Schnellzugriffe oben im Panel: alles ein/aus, zurück zum Standard des Einsatztyps
    showAll: 'Alle ein',
    hideAll: 'Alle aus',
    reset: 'Standard',
    // Ebenen-Knopf, wenn die Ebenen weder Standard noch «Alle ein/aus» sind (05.10.2026):
    // ein Punkt am Knopf, dieses Wort im Screenreader und Tooltip
    custom: 'Eigene Auswahl',
    /* Eine GeoJSON-Ebene (Leitungen, Hydranten …) lädt eine mehrere Megabyte grosse Datei.
       Die Zeile sagt selbst, wie weit sie ist – mit Zahlen, sobald der Server die Grösse
       mitschickt, sonst nur mit dem Lade-Symbol (Owner, Review-Runde 7, 20.10.2026). */
    loading: 'Wird geladen …',
    loadingOf: 'Wird geladen … {done} von {total}',
    loadEmpty: 'Keine Daten in dieser Ebene',
    loadFailed: 'Nicht geladen – aus- und wieder einschalten',
    // Die leise Zeile unter einer Ebene, die «Standard» wegen der Einsatzkategorie einschaltet
    // (Runde 14.11.2026 #11: «Standard» liess die Abwasser-Leitungen an – ohne zu sagen, warum)
    standardFor: 'Standard bei {kategorie}',
    // Die mitgelieferten Ebenen (data/demoIncident · builtinLayers) und der Titel ihrer Gruppe;
    // die Ebenen einer Station heissen, wie ihre Konfiguration sie nennt
    builtin: {
      group: 'Inhalte', taktisch: 'Taktische Zeichen', fahrzeuge: 'Fahrzeuge', fahrzeugspuren: 'Fahrzeugspuren',
      personen: 'Personen (live)', markup: 'Skizzen & Notizen', satellit: 'Satellit',
    },
  },
  // The split view of a very wide screen (lib/splitView): the edge between the open page and the Karte.
  // `half`, `close` and `full` stand at the edge while it is dragged and say what letting go does there;
  // `map` is the tab of a page that covers the Karte, `back` its spoken name.
  split: {
    edge: 'Trennung zwischen Seite und Karte', width: 'Seite {n} % breit',
    half: 'Hälfte', close: 'Loslassen: nur Karte', full: 'Loslassen: nur {page}',
    map: 'Karte', back: 'Karte daneben zeigen',
  },
} as const
