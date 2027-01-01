// German copy · the text of the «Funktionen & Hilfe» overlay.
// ⚠️ Not in `Copy`: a part of its own (../help.ts), loaded with the overlay, so its ~20 KB (gzipped)
// are not in front of the first paint. What a menu or /admin shows without opening it (`help.menu`,
// `help.videos`, `help.introFallback`) is in ./shell.ts. The rules of ../de.ts apply here too.

// Help overlay content model (authored as data so it bundles offline, no markdown dep).
// Inline markup in `lead`/`sub`/list items: **bold** for emphasis, [[Key]] for keyboard chips.
// `only` (29.09.2026) — a block or section that describes ONE kind of device: 'phone' (the two
// bars at the bottom), 'wide' (the rails left and right), 'keyboard' (shortcuts, mouse: never on
// a phone, nor on a touch-only tablet), 'large' (keyboard on a very wide screen). Help that describes the tablet on a phone contradicts the
// screen it is read on. Absent = every device. See HelpOverlay · helpDevice.
export type HelpOnly = 'phone' | 'wide' | 'keyboard' | 'large'
export type HelpBlock =
  | { kind: 'intro' } // the per-station helpIntro (or introFallback)
  | { kind: 'lead'; text: string; only?: HelpOnly }
  | { kind: 'sub'; text: string; only?: HelpOnly }
  | { kind: 'note'; text: string; only?: HelpOnly }
  | { kind: 'list'; items: string[]; only?: HelpOnly }
export interface HelpSection { id: string; title: string; icon: string; blocks: HelpBlock[]; only?: HelpOnly }

export const helpCopy = {
  helpText: {
    title: 'Was kann KP Front?',
    contents: 'Inhalt',
    close: 'Schliessen',
    // The help is long and gets opened during an Einsatz with a concrete question, not to be
    // read — the search filters the table of contents AND the sections (on a phone there is no
    // table of contents, so filtering the sections is the whole search there).
    search: 'Hilfe durchsuchen …',
    searchHint: 'Anderes Stichwort versuchen – gesucht wird in Überschriften und Text.',
    // Content of the help sections. Inline markup: **bold** for emphasis, [[Taste]] for
    // keyboard chips. blocks: lead/sub/list/note are rendered in HelpOverlay.
    sections: [
      {
        id: 'ueberblick', title: 'Überblick', icon: 'info',
        blocks: [
          { kind: 'intro' },
          { kind: 'sub', text: 'Die Arbeitsbereiche (linke Leiste)', only: 'wide' },
          { kind: 'sub', text: 'Die Arbeitsbereiche (Leiste unten)', only: 'phone' },
          { kind: 'list', only: 'wide', items: [
            '**Karte** – die taktische Karte mit Symbolen, Linien, Flächen und den Werkleitungs-Ebenen.',
            '**Module** – die Pläne des Objekts dieses Einsatzes, jedes Modul ein eigenes Feld mit seinem Namen (z. B. «Modul 1», «Modul 2/3»).',
            '**Tafel** – die leere Fläche für Skizzen und die Formularseiten der Wehr, auch ohne Objektplan.',
            '**Gebäude** – zuerst die Wahl des Gebäudes auf der Karte, danach sein Geschoss-Stapel.',
            '**Checkliste** – abarbeitbare Einsatz-Checklisten.',
            '**Trupps** – Überwachung der eingesetzten Trupps mit Zeit und Druck, mit und ohne Atemschutz.',
            '**Anwesenheit** – wer im Einsatz ist, mit Zeiten und Bemerkung; auch Gäste von ausserhalb der Personalliste.',
            '**Material** – was eingesetzt wurde, aus dem Katalog oder frei erfasst.',
            '**Rapport** – der Einsatzrapport: ein vorausgefülltes Formular, das über den ganzen Einsatz hinweg ergänzt wird – als PDF erstellt oder gedruckt.',
          ] },
          { kind: 'list', only: 'phone', items: [
            '**Karte** – die taktische Karte mit Symbolen, Linien, Flächen und den Werkleitungs-Ebenen.',
            '**Pläne** – die Tafel, die Module des Objekts dieses Einsatzes und das Gebäude mit seinen Geschossen.',
            '**Checkliste** – abarbeitbare Einsatz-Checklisten.',
            '**Trupps** – Überwachung der eingesetzten Trupps mit Zeit und Druck, mit und ohne Atemschutz.',
            '**Anwesenheit** (über **Rapport**) – wer im Einsatz ist, mit Zeiten und Bemerkung; auch Gäste von ausserhalb der Personalliste.',
            '**Material** (über **Rapport**) – was eingesetzt wurde, aus dem Katalog oder frei erfasst.',
            '**Rapport** – der Einsatzrapport: ein vorausgefülltes Formular, das über den ganzen Einsatz hinweg ergänzt wird – als PDF erstellt oder gedruckt.',
          ] },
          { kind: 'note', text: 'Leitgedanke: bedienbar um 3 Uhr morgens, nach einem halben Jahr ohne Übung. Wiedererkennen statt auswendig lernen, mit Handschuhen und offline nutzbar.' },
        ],
      },
      {
        id: 'anmelden', title: 'Anmelden & Rollen', icon: 'lock',
        blocks: [
          { kind: 'lead', text: 'Angemeldet wird einmal pro Gerät: **Wer bist du?** zeigt die Konten der Wehr – das eigene antippen, die **PIN** eingeben, **Anmelden**.' },
          { kind: 'list', items: [
            'Die Anmeldung bleibt auf dem Gerät; jedes Öffnen der App verlängert sie. **Abmelden** (im Menü) fragt zuerst nach.',
            'Ohne Netz ist keine Anmeldung möglich – ein angemeldetes Gerät öffnet gespeicherte Einsätze aber auch offline, und **Bearbeiter** können darauf einen neuen eröffnen.',
            'PIN vergessen, neues Konto nötig? Das richtet **die Verwaltung** ein – in der App selbst lässt sich keine PIN ändern.',
            'Wo die Wehr es eingerichtet hat, geht es auch mit **Mit Microsoft anmelden**.',
          ] },
          { kind: 'sub', text: 'Rollen' },
          { kind: 'list', items: [
            '**Bearbeiter** – alles: Karte, Pläne, Trupps, Verlauf, Rapport; Einsätze eröffnen und teilen.',
            '**Einsatzleiter** – sieht alles und schreibt Anwesenheit, Material, Checklisten, Rapport, Einsatzdaten und Verlauf; schliesst ab und öffnet wieder. Karte, Pläne und Trupps bleiben zum Lesen.',
            '**Betrachter** – nur lesen.',
            'Was eine Rolle nicht darf, ist gar nicht da – kein grauer Knopf. Oben steht dann **Nur ansehen**, und das Menü sagt, warum. Welches Konto welche Rolle hat, legt die Verwaltung fest.',
          ] },
        ],
      },
      {
        id: 'karte-objekte', title: 'Karte & Objekte – ohne Einsatz', icon: 'pin',
        blocks: [
          { kind: 'lead', text: 'Ohne offenen Einsatz landet KP Front hier: die Karte der Wehr mit allen Objekten, zum Nachschlagen und Vorbereiten. Das ist kein Einsatz – gemessen, markiert und nachgeschaut wird nur auf diesem Gerät, und gespeichert wird nichts davon.' },
          { kind: 'sub', text: 'Suchen & Objekte' },
          { kind: 'list', items: [
            'Das Feld oben sucht **Adressen und Objekte**. Ein Treffer öffnet seine Angaben: Gefahren, Hydranten in der Nähe und die **Objektpläne**. Getippte Koordinaten (LV95, LV03 oder WGS84) setzen dort einen Punkt.',
            'Jedes Objekt ist mit seinen Gebäuden auf der Karte umrandet und trägt seinen Namen; antippen öffnet es. Ein anderes Gebäude antippen zeigt, was das Register darüber weiss.',
            'Die Pläne des gewählten Objekts stehen in der linken Leiste und öffnen sich im selben Planleser wie im Einsatz – nur zum Lesen. Der Knopf unten links führt zurück zum Objekt.',
          ], only: 'wide' },
          { kind: 'list', items: [
            'Die Suche oben rechts findet **Adressen und Objekte**. Ein Treffer öffnet seine Angaben: Gefahren, Hydranten in der Nähe und die **Objektpläne**. Getippte Koordinaten (LV95, LV03 oder WGS84) setzen dort einen Punkt.',
            'Jedes Objekt ist mit seinen Gebäuden auf der Karte umrandet und trägt seinen Namen; antippen öffnet es. Ein anderes Gebäude antippen zeigt, was das Register darüber weiss.',
            'Die Pläne stehen als Zeilen in den Angaben des Objekts und öffnen sich im selben Planleser wie im Einsatz – nur zum Lesen. «Zurück» unten führt zur Karte.',
          ], only: 'phone' },
          { kind: 'list', items: [
            '**Objektbesuch** und **Melden** in den Angaben starten die Erfassung, wo die Wehr sie eingerichtet hat.',
          ] },
          { kind: 'sub', text: 'Werkzeuge' },
          { kind: 'list', items: [
            '**Punkt setzen** – ein Punkt mit Adresse und Koordinaten (LV95 + WGS84) zum Kopieren. Langes Drücken auf die freie Karte setzt ihn ebenso.',
            '**Messen** – Strecke oder Fläche.',
            '**Gefahrgut** – UN-Nummer eingeben: die Angaben nach ADR/ERG und die Abstände als Kreise um den gewählten Punkt.',
            '**Ebenen** – Leitungen, Hydranten, Wetter-Radar und die Stationsdaten; eine eigene Einstellung, unabhängig von jedem Einsatz.',
            '**Checkliste** – die Checklisten und Geräte-Anleitungen der Wehr zum Lesen, mit eigener Suche.',
          ] },
          { kind: 'list', only: 'keyboard', items: [
            'Mit Tastatur: alle Kürzel dieser Ansicht unter **Tastaturkürzel** › «Karte & Objekte».',
          ] },
          { kind: 'note', text: 'Läuft ein Einsatz, steht er oben in der Leiste – rot, bei einer Übung schraffiert und mit dem Wort «Übung» –, und ein Tipp öffnet ihn. Ein Alarm wird angezeigt, aber nie von selbst geöffnet.' },
        ],
      },
      {
        id: 'einsatz', title: 'Einsätze verwalten', icon: 'swap',
        blocks: [
          { kind: 'lead', text: 'Alles im **Menü** oben links – im Einsatz trägt es den Einsatznamen, auf «Karte & Objekte» das Zeichen der Wehr.' },
          { kind: 'list', items: [
            'Zuoberst der offene Einsatz: **Ändern** (die Einsatzdaten), **Teilen**, **Präsentieren** und **Abschliessen** – die Zahl daran nennt die Pflichtangaben, die im Rapport noch fehlen.',
            'Darunter die anderen laufenden Einsätze – antippen wechselt. Laufen mehrere, zeigt der Einsatz oben auf «Karte & Objekte» ein **+N**; im Einsatz trägt der Menüknopf einen roten Punkt, wenn ein neuer Alarm wartet oder ein anderer Einsatz einen Atemschutz-Alarm hat, und einen grauen, wenn nur ein weiterer Ernstfall läuft.',
            '**Neuer Alarm** – ein eingegangener Alarm, der noch kein Einsatz ist: **Öffnen** eröffnet ihn. Das **✕** blendet nur die Meldung auf diesem Gerät aus; in **Einsätze** bleibt er mit der Glocke stehen, bis ihn jemand öffnet. Ein ausgeblendetes **Alarm aktualisiert** holt **Zeigen** im Einsatzmenü zurück.',
            '**Einsatz eröffnen** – ein Einsatz von Hand, ohne Alarm. Die erste Frage ist **Ernstfall | Übung**, danach Ort (Objekt, Adresse, Koordinaten oder auf der Karte) und Stichwort. Halb Getipptes bleibt stehen, auch wenn die App neu lädt. Das geht auch ohne Netz (siehe «Mehrgeräte & Offline»).',
            '**Alle Einsätze** – auch die abgeschlossenen: antippen öffnet zum Lesen, **Wieder öffnen** zum Ergänzen.',
            '**Einsatz verlassen** – zurück zur Karte; der Einsatz läuft weiter.',
            '**Abschliessen** schliesst den laufenden Einsatz ab – derselbe Dialog wie im Rapport, mit derselben Liste dessen, was noch offen ist. Gibt es weder ein PDF noch einen fertigen Druck, steht **Rapport noch nicht erstellt** darin; stammt der Rapport von vor einem Nachtrag, **Rapport von … – vor dem Nachtrag**. **Trotzdem abschliessen** geht.',
          ] },
          { kind: 'sub', text: 'Übung' },
          { kind: 'list', items: [
            'Eine Übung ist ein Einsatz wie jeder andere – alles funktioniert gleich. Sie zählt nicht zur Einsatzstatistik und steht schraffiert und mit dem Wort «Übung» in der Leiste.',
            'Eröffnen: **Einsatz eröffnen** › **Übung** – der Knopf heisst dann **Übung eröffnen**. Ein laufender Einsatz wird über **Ändern** zur Übung oder zurück.',
            'Löschen lässt sich in **Alle Einsätze** nur eine abgeschlossene Übung, die von Anfang an eine war. Alle anderen löscht die Verwaltung.',
          ] },
        ],
      },
      {
        id: 'alarme', title: 'Alarme auf diesem Gerät', icon: 'bell',
        blocks: [
          { kind: 'lead', text: 'Fehlt für den Alarm etwas, steht es oben auf der Karte, zum Beispiel **Keine Verbindung** oder **Alarm fehlt**. Steht dort nichts, ist alles in Ordnung.' },
          { kind: 'list', items: [
            'Unter **Einstellungen › Dieses Gerät** steht, ob die Mitteilungen eingerichtet sind. Tippe auf **Testalarm** und sperre das Gerät: Die Mitteilung kommt nach 10 Sekunden. Auf «Lautlos» kommt sie ohne Ton.',
            '«Neuer Einsatz» geht an **Bearbeiter**. Die Zeile **Konto** zeigt Einschränkungen für **Einsatzleiter** und **Betrachter**.',
            '**Atemschutz**-Alarme (überfällig, Alarmdruck, Notfall) klingen auf jedem Gerät, das den Einsatz offen hat, mit jedem Konto.',
            '**Mitteilungen ausschalten** stoppt sie auf diesem Gerät. Alarme in der offenen App bleiben aktiv.',
          ] },
        ],
      },
      {
        id: 'navigation', title: 'Navigation & Oberfläche', icon: 'cursor',
        blocks: [
          { kind: 'lead', text: 'Drei feste Zonen: die Bereichsleiste links, die Einsatzleiste oben, die Werkzeugleiste rechts.', only: 'wide' },
          { kind: 'lead', text: 'Zwei Leisten unten, eine oben: ganz unten die Bereichsleiste, darüber die Werkzeugleiste, oben die Einsatzleiste.', only: 'phone' },
          { kind: 'sub', text: 'Untere Leisten', only: 'phone' },
          { kind: 'list', only: 'phone', items: [
            'Die **Bereichsleiste** ganz unten hat fünf Felder: Karte, Pläne, Checkliste, Trupps und Rapport. **Pläne** und **Rapport** stehen für mehrere Seiten (Rapport, Anwesenheit, Material): die Auswahl öffnet sich im Einsatz beim ersten Antippen, danach durch nochmaliges Antippen oder Gedrückthalten.',
            'Darüber die **Werkzeugleiste** der Karte bzw. des Plans. **+** ist die eine Tür zu allem, was darauf gesetzt wird.',
            'Ein Knopf, auf dem nur ein Zeichen steht, sagt sein Wort, wenn man ihn **gedrückt hält**. In den **Einstellungen** schreibt «Beschriftung der Werkzeugleisten» die Wörter dauerhaft darunter.',
          ] },
          { kind: 'sub', text: 'Linke Leiste', only: 'wide' },
          { kind: 'list', items: [
            'Mit Tastatur und Maus steht an den Feldern der linken und der rechten Leiste, die ein Tastaturkürzel haben, der Buchstabe dazu – ebenso an «Verlauf» und «Eintrag» oben. Alle Kürzel stehen unter **Tastaturkürzel**.',
            'Am rechten Rand der Leiste ziehen klappt sie mit Beschriftungen auf bzw. wieder zu.',
          ], only: 'wide' },
          { kind: 'sub', text: 'Obere Einsatzleiste' },
          { kind: 'list', items: [
            'Links der Einsatz-Name mit dem **Menü** (Einsatz abschliessen, die anderen laufenden Einsätze, Einstellungen, diese Hilfe …) und der **Einsatzuhr**.',
            'Rechts das **Wetter**, **Rückgängig/Wiederherstellen**, **Verlauf** und **Eintrag**.',
          ], only: 'wide' },
          { kind: 'list', only: 'phone', items: [
            'Links der Einsatz-Name mit dem **Menü** (Einsatz abschliessen, die anderen laufenden Einsätze, Einstellungen, diese Hilfe …), rechts **Rückgängig** und der **Verlauf**.',
            'Der Knopf unten rechts ist **Eintrag**.',
          ] },
          { kind: 'list', items: [
            'Steht auf der Tafel-Seite **Rapport** unter «Nächster Rapport» eine **Zeit**, zeigt die Einsatzleiste sie neben der Einsatzuhr, solange Platz ist. Im **Menü** steht sie immer beim offenen Einsatz.',
          ] },
          { kind: 'sub', text: 'Meldeleiste' },
          { kind: 'list', items: [
            'Oben bei der Einsatzleiste liegt **ein** Streifen für alles, was ansteht und liegen bleibt, bis jemand etwas tut: ein überfälliger Atemschutztrupp, ein neuer Alarm, eine fällige Erinnerung, ungeprüfte Alarmangaben, ein bereitstehendes Update. Jede Meldung ist eine Zeile untereinander – keine Karten mehr, die sich gegenseitig verdecken.',
            'Die Reihenfolge ist fest, nicht nach Eingang: zuerst der **Atemschutz**, dann der **Alarm**, dann die **Erinnerung**. Was auf jemanden wartet, steht immer über dem, was von selbst wieder verschwindet.',
            'Es wirken nur die beschrifteten Knöpfe, der Pfeil, das **✕** und – wo die Meldung einen Ort hat – ihr **Titel**. Ein Tipp irgendwo sonst auf die Zeile tut nichts: Lesen darf nicht dasselbe sein wie Handeln. Steht nichts an, ist der Streifen gar nicht da.',
            'Verdeckt der Streifen etwas, legt der **Pfeil** an der ersten Meldung oder ein Wisch zur Einsatzleiste hin (nach oben, neben der Leiste nach links) alle Meldungen in **ein** Zeichen in der Einsatzleiste. Ein Tipp darauf holt sie zurück. Der Atemschutz-Alarm klingt weiter; was neu kommt oder dringender wird, erscheint wieder ganz.',
          ] },
          { kind: 'sub', text: 'Rechte Werkzeugleiste', only: 'wide' },
          { kind: 'list', items: [
            'Die Zeichen- und Platzierwerkzeuge.',
            'Darunter, in der Ecke unten rechts, die **Ansichtsleiste** – immer sichtbar, auch wenn die Werkzeuge scrollen: auf der Karte **Ebenen** und **Ansichten** (der Kompass), im Plan **Einpassen** und der Nordpfeil; mit der Maus dazu **−** und **+**.',
          ], only: 'wide' },
          { kind: 'sub', text: 'Seite neben der Karte', only: 'large' },
          { kind: 'list', only: 'large', items: [
            'Auf sehr breiten Monitoren (ab etwa 2200 Pixel) öffnet eine Seite links, und die Karte bleibt rechts daneben stehen. Den Rand dazwischen ziehen macht die Seite breiter oder schmaler, ein Doppelklick darauf teilt den Platz in zwei Hälften.',
          ] },
        ],
      },
      {
        id: 'tastatur', title: 'Tastaturkürzel', icon: 'type', only: 'keyboard',
        blocks: [
          { kind: 'lead', text: 'Wer mit Tastatur arbeitet, erreicht alles ohne Maus. Kürzel wirken nicht, während in einem Textfeld getippt wird, und nicht hinter einem offenen Fenster. Hat ein Feld eine Taste, steht ihr Buchstabe darauf – in beiden Leisten, in der Ansichtsleiste unten rechts und an «Verlauf» und «Eintrag» oben.' },
          { kind: 'sub', text: 'Bereiche wechseln' },
          { kind: 'list', items: [
            'Zahlen öffnen das Plan-Modul mit dieser Nummer – welche es gibt, richtet sich nach den Modulen dieser Wehr: [[1]] Modul 1, [[2]] oder [[3]] das Modul «2/3», [[4]] Modul 4 …',
            '[[K]] Karte · [[C]] Checkliste · [[A]] Trupps (A wie Atemschutz) · [[P]] Anwesenheit · [[M]] Material · [[R]] Rapport – jeweils der erste Buchstabe des Bereichs (Anwesenheit: P wie Personal).',
            '[[⌘]] [[[]] / [[⌘]] [[]]] blättert Schritt für Schritt durch alle Bereiche (auch Tafel und Gebäude, die keine Nummer haben).',
          ] },
          { kind: 'sub', text: 'Werkzeuge (Karte & Plan gleich)' },
          { kind: 'list', items: [
            '[[V]] Auswahl · [[W]] Mehrfach · [[S]] Symbol · [[L]] Linie · [[F]] Fläche · [[U]] Sperrkreis · [[N]] Notiz · [[T]] Trupp · [[D]] Messen.',
          ] },
          { kind: 'sub', text: 'Bearbeiten' },
          { kind: 'list', items: [
            '[[⌘]] [[Z]] Rückgängig · [[⌘]] [[⇧]] [[Z]] Wiederherstellen · [[⌘]] [[D]] Duplizieren · [[⌫]] löscht die Auswahl.',
            '[[Esc]] nimmt pro Druck eine Schicht zurück, bis die Karte wieder frei ist: Ebenen / Ansichten → ein Symbol, das gerade gesetzt wird, oder Koordinaten abgreifen → das Werkzeug → das Notiz-Panel → die Auswahl – auf den Plänen in derselben Reihenfolge. Ein Menü, eine Karte oder ein Fenster darüber schliesst [[Esc]] zuerst und allein. In einem Feld verlässt [[Esc]] nur das Feld, das Getippte bleibt; den **Eintrag** schliesst es, der Text bleibt für das nächste Öffnen.',
          ] },
          { kind: 'sub', text: 'Ansicht & Panels' },
          { kind: 'list', items: [
            '[[+]] / [[−]] Zoom · [[0]] Einpassen · [[G]] Mein Standort · [[X]] Koordinaten abgreifen ein/aus. «Nach Norden» hat keine Taste – dafür ist der Kompass da, der immer sichtbar ist und mitdreht.',
            '[[J]] Verlauf · [[E]] Eintrag · [[B]] Ebenen · [[⌘]] [[,]] Einstellungen · [[?]] diese Hilfe.',
            'Auf der **Tafel** blättern [[Bild↑]] / [[Bild↓]] durch ihre Seiten.',
          ] },
          { kind: 'sub', text: 'Karte & Objekte (ohne Einsatz)' },
          { kind: 'list', items: [
            'Dieselben Tasten, wo es dasselbe gibt: [[K]] Karte · [[C]] Checkliste · Zahlen die Module des gewählten Objekts · [[D]] Messen · [[B]] Ebenen · [[G]] Mein Standort · [[0]] Einpassen · [[+]] / [[−]] Zoom · [[⌘]] [[,]] Einstellungen · [[?]] diese Hilfe.',
            'Dazu, was es nur hier gibt: [[P]] Punkt setzen · [[U]] Gefahrgut (U wie UN-Nummer) · [[/]] oder [[⌘]] [[K]] die Suche.',
            '[[Esc]] geht Schritt für Schritt zurück zur Karte: Suche → Ansichten → Werkzeug → offener Plan → Auswahl.',
          ] },
        ],
      },
      {
        id: 'lage', title: 'Karte – die taktische Karte', icon: 'map',
        blocks: [
          { kind: 'lead', text: 'Die taktische Karte über dem realen Kartenhintergrund (Einsatzgebiet und Umgebung).' },
          { kind: 'list', items: [
            '**Basiskarte** (zuoberst im Ebenen-Panel) wechselt den Hintergrund: Carto, OpenStreetMap oder Satellit.',
            '**Ansichten** – der Kompass (unten rechts, am Telefon in der Werkzeugleiste neben Ebenen) – hat **Nach Norden** (nur wenn die Karte gedreht ist), **Einpassen**, **Mein Standort**, **Koordinaten abgreifen** und die gespeicherten Ansichten; am Telefon steht **Mein Standort** auch als runder Knopf auf der Karte; mit der Maus stehen **−** und **+** daneben. Beim Abgreifen auf die Karte tippen, um einen Punkt (LV95 + WGS84) festzuhalten. **Punkt teilen** schickt ihn als Link an Partner – ohne Einsatzdaten, ohne Login.',
            '**Wetter** steht laufend in der Einsatzleiste: Temperatur, ein Pfeil in die Richtung, in die der Wind zieht, und seine Stärke – die Ausbreitungsrichtung auf einen Blick. Ein Tipp zeigt Böen und Richtung in Grad.',
            '**Fahrzeuge** erscheinen live per GPS (Name + Ausrichtung), die eigene Position als ruhiger blauer Punkt.',
            '**Gebäude-Info** unten links nennt, was das Gebäude am Einsatzort an Gefahren hat (⚠ Gas · PV) – die Zahl daneben zählt die Sofortmassnahmen – und öffnet den Steckbrief: Gefahren, **Sofortmassnahmen** und Bemerkungen zuoberst, darunter die Register-Angaben. Beim ersten Öffnen des Einsatzes auf diesem Gerät geht er von selbst auf, damit er gelesen wird – die Karte bleibt bedienbar. ✕ schliesst ihn; danach öffnet ihn der Chip. Bei einem anderen Einsatzort oder Objekt mit Inhalt erscheint er nochmals.',
            '**Personen** – das Feld neben der Gebäude-Info erscheint, sobald ein Zeichen **Rettung** oder eine Sammelstelle gesetzt ist, auf der Karte und auf jedem Plan. Ein Tipp öffnet die **Personenübersicht**: wer vermisst, eingesperrt oder gerettet ist und wie viele an jeder Sammelstelle sind. Ein Tipp auf eine Zeile zeigt das Zeichen.',
            '**Magazin** – der Chip erscheint, sobald laut Anwesenheit jemand im Magazin ist. Er zählt sie; ein Tipp zeigt die Namen.',
          ] },
        ],
      },
      {
        id: 'ebenen', title: 'Ebenen & Daten', icon: 'layers',
        blocks: [
          { kind: 'lead', text: 'Über **Ebenen** blendest du die Werkleitungs- und Gefahren-Daten ein – geordnet nach Typ.' },
          { kind: 'list', items: [
            '**Inhalte** – Taktische Zeichen, Fahrzeuge, Fahrzeugspuren, Personen (live), Skizzen & Notizen. Ist eine der Ebenen Taktische Zeichen, Fahrzeuge oder Skizzen & Notizen ausgeblendet, trägt der Knopf **Ebenen** einen Punkt.',
            '**Station** – Unterirdische Bauten (Tiefgaragen, Schutzräume, Tunnel) aus der amtlichen Vermessung, gestrichelt ab Strassenzoom; standardmässig eingeblendet.',
            'Welche Ebenen es gibt, hängt an den Geodaten dieser Wehr – nichts davon ist mitgeliefert. Üblich sind:',
            '**Abwasser** – Schmutz/Misch, Regen/Rein, Schächte / Gully.',
            '**Gas** – Leitungen.',
            '**Strom** – Leitungen, PV-Anlagen.',
            '**Gefahren** – Hochwasser, Überschwemmungstiefe.',
          ] },
          { kind: 'lead', text: 'Jede Ebene lässt sich ein-/ausblenden und in der Deckkraft regeln.' },
          { kind: 'list', items: [
            'Für offline vorgeladen wird von selbst – was bereitliegt, sagt **Einstellungen › Dieses Gerät** (siehe «Mehrgeräte & Offline»).',
          ] },
          { kind: 'note', text: 'Die Werkleitungsdaten decken das konfigurierte Einsatzgebiet ab und sind lokal verfügbar – sie funktionieren auch offline.' },
        ],
      },
      {
        id: 'zeichnen', title: 'Zeichnen & Symbole', icon: 'pen',
        blocks: [
          { kind: 'lead', text: 'Die Werkzeuge der Karte – auf dem Plan dieselben.' },
          { kind: 'list', items: [
            '**Symbol** – das taktische Zeichen (FKS/VKF). Schnellwahl der häufigsten Zeichen oder Suche in der ganzen Bibliothek. Tippen platziert; mit «Mehrere platzieren» mehrere nacheinander setzen.',
            '**Formen** – im selben Fenster, hinter den Gefahren: **Pfeil**, **Rechteck** und **Rotation** (mit Träger Heli oder TLF), für alles, wofür es kein taktisches Zeichen gibt. Der Griff dreht; beim Rechteck ziehen eigene Griffe Breite und Höhe, beim Pfeil setzt das Ende Strecke und Richtung. Beim Pfeil schaltet **Stopp-Balken** den Querbalken quer zur Spitze ein – die Entwicklungsgrenze: bis hier, und dort gestoppt.',
            '**Auswahl** – Objekte antippen, verschieben, im Editor anpassen.',
            '**Mehrfach** – nochmals auf **Auswahl** tippen, während sie aktiv ist: der Knopf wechselt auf Mehrfach (Zeichen und Wort), und ein gezogener Rahmen wählt mehrere Symbole/Zeichnungen auf einmal aus. Ein weiterer Tipp führt zurück zur Auswahl.',
            '**Linie** – ziehen (**Freihand**) oder Punkte tippen (**Punkte**, ✓ Fertig). Im Editor zuoberst das **Linienende** – Pfeil, Pfeil mit Stopp (Entwicklungsgrenze), Teilstück (die Leitung teilt sich) –, darunter die **Linienart**: durchgezogen, gestrichelt, Haltelinie, Wasserabwurfzone. **Richtung umkehren** setzt das Linienende ans andere Ende, ohne die Linie zu verschieben.',
            '**Fläche** – Umriss ziehen (**Freihand**) oder Ecken tippen und ✓ (**Punkte**); Ecken ziehen, einfügen, gedrückt halten entfernt eine.',
            '**Absperrkreis** (in der Leiste «Sperrkreis») – von der Mitte zum Rand ziehen setzt den Radius in Metern (Füllung einstellbar).',
            '**Notiz** – freier Text direkt auf die Karte.',
            '**Trupp** – den Marker eines Trupps setzen: tippen und den Trupp wählen.',
            '**Messen** – Strecke (Distanz + Höhenprofil) oder Fläche (Inhalt + Umfang). Punkte ziehen verschiebt, das **+** in der Mitte einer Strecke setzt einen Zwischenpunkt, einen Punkt **gedrückt halten** entfernt ihn (mit der Maus: Rechtsklick).',
            '**Messpunkt** – für Gasmessungen (CO, Ex, O₂, H₂S) an einer Stelle, auf der Karte oder einem Geschoss: im Symbol-Fenster «Messpunkt» suchen, setzen, Werte eintragen. Gelb = A1 (Voralarm), rot = A2 (Hauptalarm); ein alter Wert trägt sein Alter («18′»). **Messungen** listet alle Messpunkte.',
            '**Wassertransport** – unter dem Höhenprofil einer Strecke oder in einer Leitung: Schlauch-Ø, Wassermenge, Quelle (Hydrant, Löschweier, Pumpe) und Eingangsdruck wählen; das Diagramm zeigt den Druck entlang der Leitung und setzt die Pumpen. **Als Leitung auf die Karte** behält die Rechnung; an einer Leitung zeichnet der Schalter **Pumpen auf Karte** sie als Symbole.',
          ] },
          { kind: 'sub', text: 'Symbol-Voreinstellungen' },
          { kind: 'lead', text: 'Jedes Symbol bringt nur die sinnvollen Regler mit: **Drehung** bei gerichteten Zeichen (Pfeile, Leitern, Wände), **Anzahl** wo mehrere zählen, **Geschoss** bzw. ein **Geschoss-Bereich** (z. B. Treppe/Lift), **Ausbreitung** bei Schadenlagen – plus passende Eingabefelder (z. B. Name, Stoff, Status).' },
        ],
      },
      {
        id: 'wassertransport', title: 'Wassertransport', icon: 'drop',
        blocks: [
          { kind: 'lead', text: 'Rechnet eine Transportleitung durch: wie viel Druck wo ankommt und wo die Pumpen stehen müssen. Eine **Planungshilfe** – die Quellen der Zahlen stehen hinter dem **ⓘ** im Kopf (AGV, FKS).' },
          { kind: 'sub', text: 'Leitung zeichnen' },
          { kind: 'list', items: [
            'Mit **Linie** der Strasse entlang zeichnen, **von der Quelle zum Einsatzort** – das Wasser läuft vom ersten zum letzten Punkt. Die Leitung antippen (steht ihr Name dann unten: **Bearbeiten**), **Vermessung** öffnen und **Wassertransport berechnen** tippen (braucht Netz; eine gespeicherte Rechnung öffnet sich auch ohne Netz – fehlt dort das Höhenprofil, sind die Zahlen geschätzt).',
            'Oder zuerst ausprobieren: **Messen › Strecke**, unter dem Höhenprofil **Wassertransport berechnen**. **Als Leitung auf die Karte** übernimmt die Strecke mit der ganzen Rechnung.',
            'Falsche Richtung? **⇄** im Kopf kehrt sie um, die Zeichnung bleibt. Der Buchstabe am Anfang der Leitung (**H**, **W**, **P**) zeigt, wo die Quelle ist.',
          ] },
          { kind: 'sub', text: 'Quelle, Wasser, Eingangsdruck' },
          { kind: 'list', items: [
            '**Schlauch-Ø** – 55, 75, 2× 75 oder 110 mm (in einer Leitung die Zeile **Schlauch**, dort auch 40 mm); die Reibung kommt aus der AGV-Tabelle.',
            '**Wasser** – die Menge, die am Ende ankommen soll (l/min). Vorschläge wählen oder eine andere Menge eintippen.',
            '**Quelle** – Hydrant, Löschweier oder Pumpe. **Eingangsdruck** ist der Druck, mit dem die Leitung dort beginnt: beim Hydranten der Ruhedruck, bei der Pumpe ihr Ausgangsdruck. Ein Löschweier hat keinen Vordruck – die erste Pumpe steht an der Quelle.',
          ] },
          { kind: 'sub', text: 'Das Diagramm lesen' },
          { kind: 'list', items: [
            'Die schwarze Linie ist der **Druck** entlang der Leitung, darunter das **Gelände**. Die Bänder: grün **gut** über 3 bar, gelb **knapp** 2–3 bar, rot **zu wenig** unter 2 bar.',
            'Die Punkte **P1**, **P2** … sind die Pumpen – automatisch dort gesetzt, wo der Druck auf 2 bar fällt (FKS: eine Pumpe braucht mindestens 2 bar Eingangsdruck). Auf der Karte tragen sie dieselben Namen.',
            'Über das Diagramm fahren oder mit dem Finger darauf tippen zeigt den Druck an dieser Stelle – auf der Karte erscheint der Punkt dazu.',
            'Darunter **Aufstieg/Abstieg** und **Druck am Ende**. Bei **Schläuche** steht die Reserve separat, z. B. «34 + 3 Reserve × 20 m».',
          ] },
          { kind: 'sub', text: 'Pumpen verschieben' },
          { kind: 'list', items: [
            'Eine Pumpe antippen zeigt, wo sie steht, ihren **Eingangsdruck** und den **Ausgangsdruck** (mit **−**/**+** einstellbar).',
            'Eine Pumpe **ziehen** – im Diagramm seitwärts oder auf der Karte der Leitung entlang – stellt sie an einen festen Platz («von Hand»); die Pumpen danach werden neu gerechnet. Danach erscheint **Alle Pumpen automatisch** und setzt alles zurück.',
            '**Pumpen auf Karte** zeichnet die Pumpen als Motorspritzen auf die Karte und in den gedruckten Kroki. Eine Pumpe auf der Karte antippen öffnet die Leitung mit offener **Vermessung**.',
          ] },
          { kind: 'sub', text: 'Warnungen' },
          { kind: 'list', items: [
            '**Pumpe 1: Eingangsdruck unter 2 bar** – eine von Hand gesetzte Pumpe steht zu weit hinten; näher zur Quelle ziehen oder **Alle Pumpen automatisch**. **Kein Druck**: dort kommt gar kein Wasser mehr an.',
            '**Mehr als üblich** – sehr viele Pumpen; daneben steht, wie viele ein anderer Schlauch-Ø bräuchte.',
            '**Ohne Höhenprofil gerechnet** – eine Leitung holt ihr Höhenprofil online von swisstopo, sobald ihre **Vermessung** offen ist oder sie Pumpen zeichnet, und das Gerät behält es bis zu 30 Tage. Wurde ihr Verlauf nie online geladen – etwa offline gezeichnet oder verschoben – oder liegt er ausserhalb der Schweiz, hat sie keines: Der Wassertransport rechnet dann ohne Steigung, die Zahlen sind geschätzt.',
            '**Ausserhalb der AGV-Tabelle** – die Wassermenge pro Schlauch liegt über der Tabelle; auch dann sind die Zahlen geschätzt.',
            'Eine Pumpenwarnung wird beim Auftauchen einmal im **Verlauf** notiert und erscheint damit im Rapport.',
          ] },
        ],
      },
      {
        id: 'plan', title: 'Plan – Module & Gebäude', icon: 'doc',
        blocks: [
          { kind: 'lead', text: 'Pro Objekt eine Arbeitsfläche über den Modul- und Gebäudeplänen – geschossweise, mit eigenen Werkzeugen.' },
          { kind: 'list', items: [
            'Unten links steht der Chip des **Objekts** mit einem Lämpchen – antippen öffnet «Plan · …» mit den Zeilen **Objekt** (anderes Objekt wählen), **Karte** und **Massstab**. Das Objekt bestimmt die Pläne, die zur Wahl stehen.',
            'Dieselben Werkzeuge wie auf der Karte: **Auswahl**, **Symbol**, **Linie**, **Fläche**, **Absperrkreis**, **Notiz**, **Trupp** und **Messen**.',
            '**Geschosse** als Stapel: mit den **OG/UG**-Knöpfen am Plan ein Geschoss darüber/darunter hinzufügen.',
            '**Einpassen** und der Nordpfeil in der Ansichtsleiste, wie auf der Karte.',
            '**Trupps** als farbige Marker; die **Spuren** eines Trupps zeigen seinen Weg: **Markieren** an seinem Marker setzt den nächsten Punkt, **Mehr** blendet sie ein und aus. Trupp-Chips, deren Trupp «raus» ist, werden ausgegraut/durchgestrichen.',
            '**Foto-Seiten** – auf der **Tafel** unter **+ Seite** **Foto aufnehmen**, **Foto aus der Mediathek** oder **Foto aus dem Verlauf** wählen, z. B. für den Fluchtplan im Treppenhaus. Darauf gehen alle Werkzeuge des Plans und die Trupp-Chips. Im Rapport druckt die Seite mit ihrer Zeichnung, solange unter **Weitere Druckoptionen** **Fotos** angehakt ist. Unter **+ Seite** nimmt **Seite entfernen** die offene Fotoseite weg, ↶ holt sie samt Zeichnung zurück.',
            '**Massstab** – unter **Messen** «Massstab» wählen (oder in der Zeile **Massstab** hinter dem Objekt-Chip kalibrieren), die Schritte stehen unten von selbst: die zwei Enden des gedruckten Massstabs antippen, dann die reale Länge eingeben; **Abbrechen** beendet es. Danach zeigen Linien, Flächen und **Messen** echte Meter. Auf einem Plan ohne Massstab beginnt **Messen** damit – das Feld ist leer, bis eine Länge eingetippt ist, danach misst **Strecke**, und **Rückgängig** nimmt eine falsche Kalibrierung zurück. Auf einer **Foto**-Seite der **Tafel** die zwei Enden einer bekannten Strecke antippen, z. B. einer Türbreite – jedes Foto hat seinen eigenen Massstab.',
            'Ein Blatt, das mit der Karte **verknüpft** ist, misst schon von selbst – ebenso der Geschoss-Stapel des Gebäudes, der seine Grösse aus dem Grundriss kennt. Dort sagt die Zeile **Massstab** hinter dem Objekt-Chip, woher er kommt. Von Hand kalibriert wird nur, was nicht verknüpft ist.',
            '**Schnelle Handnotiz?** Der Plan ist die Skizzenfläche: frei zeichnen, durchstreichen, kritzeln. Die Karte bleibt strukturiert (Symbole, Linien, Notizen), damit Rapport und Verlauf sauber bleiben.',
          ] },
          { kind: 'list', only: 'large', items: [
            'Auf sehr breiten Monitoren stehen die **Geschosse** nebeneinander statt im Stapel, wenn sie so grösser werden – das oberste zuerst.',
          ] },
          { kind: 'sub', text: 'Karte verknüpfen (Georeferenz)' },
          { kind: 'list', items: [
            '**Karte verknüpfen** (hinter dem Objekt-Chip) legt dieses Blatt auf die Karte: der Plan gibt die halbe Fläche frei, daneben liegt die Karte. Am Telefon reicht der Platz für beides nicht – dort schaltet die Leiste unten zwischen **Karte** und dem Plan, man schiebt die Stelle unter das Fadenkreuz und tippt **+**; die Lupe unten links zeigt, worauf es steht, und der Status **0/2** öffnet die Schritte. Dieselbe Stelle auf beiden Flächen setzen – Hausecke, Hydrant, Wegkreuzung. **Die Reihenfolge ist egal**: gesetzte Hälften suchen sich ihr Gegenstück selber, und man darf beliebig zwischen den Flächen wechseln. Zwei Punkte genügen fürs Auflegen.',
            'Die **Ampel** in der Leiste sagt die ganze Zeit, woran man ist: zwei Punkte lösen exakt und sind damit **ungeprüft** – erst der dritte misst die Abweichung («4 Punkte · ⌀ 1.2 m»). **Überlagerung prüfen** legt das Blatt zur Sichtprüfung auf die Karte.',
            'Ein gesetztes Kreuz **ziehen** verschiebt es, **antippen** öffnet **Verschieben**, **Punkt entfernen** oder **Behalten**. Ein Tipp auf **Verknüpft** öffnet die **Genauigkeit** mit Paaren und Abweichung; **Kopieren** kopiert die Punkte auf ein anderes Modul desselben Objekts, **Entfernen** nimmt sie weg (mit Rückfrage nur auf einem Stationsplan; sonst ↶). **Schliessen** verwirft nichts – Gesetztes ist längst gespeichert.',
            'Ab da zeigen **beide Flächen dieselben Objekte** – keine Kopie, dasselbe Objekt: antippen zeigt die Angaben, ziehen verschiebt, Eckpunkte und Griffe sind auf beiden Seiten dieselben.',
            'Wo ein Objekt **steht**, entscheidet die zuletzt setzende Hand: auf ein Blatt gezogen, steht es auf dem Blatt – und wird mitverschoben, wenn die Verknüpfung korrigiert wird. Auf die Karte gezogen, steht es am Boden. Eine korrigierte Verknüpfung verortet alles, was auf dem Blatt steht, neu – eine Zeile im Verlauf, ein ↶ nimmt sie zurück. **Blattform gemessen** ist dieselbe Neuverortung ohne Handgriff: die App hat das geöffnete Blatt vermessen und die Verknüpfung in der richtigen Form neu gelöst. Beim **Entfernen** der Verknüpfung geht nichts verloren: Blatt und Karte behalten beide, was sie zeigen.',
            'In den **Ebenen** bekommt jedes verknüpfte Blatt eine eigene Zeile («Plan (Modul 2)»): das Blatt selbst als Bild unter der Karte. Die Objekte darauf brauchen keine eigene Zeile mehr – sie gehören zu der Ebene, auf der sie gesetzt wurden.',
          ] },
          { kind: 'note', text: '**Gebäude** ist EINE Kachel in der Bereichsleiste: solange keines gewählt ist (Umriss-Symbol), zeigt sie die Gebäudeumrisse live von OpenStreetMap – Gebäude antippen, übernehmen, und aus der Kachel wird der Geschoss-Stapel. Hat der Einsatz einen Ort, ist das Gebäude dort schon markiert – prüfen und übernehmen genügt. Wo das Konto Gebäude wählen darf, führt danach der Gebäude-Chip unten links über «Plan · …» und dessen erste Zeile **anderes Gebäude wählen** zurück zur Auswahl. **Modul 6** (Geschosspläne) ist standardmässig ein reiner Blätter-/Zoom-Betrachter – annotiert wird auf dem Geschoss-Stapel des Gebäudes, nicht auf dem Modul-6-PDF. Ob ein Modul Betrachter ist, steht in der Modul-Konfiguration dieser Wehr.' },
          { kind: 'note', text: '**Wie herum steht das Gebäude?** Ein Tipp auf den **Nordpfeil** des Geschoss-Stapels (in der Ansichtsleiste) öffnet das kleine Fenster «Gebäude drehen»: ein Regler **Drehung** mit Vorschau, dazu **Norden oben** und **Auf Längsachse drehen** als je ein Tipp. Der Umriss dreht sich mit, die Markierungen bleiben, wo sie am Gebäude liegen – und die gedruckten Geschossseiten zeigen den eingestellten Winkel.' },
        ],
      },
      {
        id: 'atemschutz', title: 'Trupps & Atemschutz\u00ADüberwachung', icon: 'stopwatch',
        blocks: [
          { kind: 'lead', text: 'Lückenlose Überwachung jedes Atemschutztrupps nach FKS – das Sicherheitssignal ist die **Zeit seit dem letzten Funkkontakt**, nicht eine geschätzte Restzeit.' },
          { kind: 'sub', text: 'Trupp anmelden' },
          { kind: 'list', items: [
            'Unter **Trupp** kommt jede Person über **Person suchen …** dazu. Ein Tipp auf einen Namen im Trupp macht ihn zum Gruppenführer (**GF**), das **✕** daneben nimmt ihn aus dem Trupp.',
            'Die Suche findet das ganze Personal, nicht nur die Anwesenden; neben jedem Namen steht, was dagegen spricht (nicht anwesend, Magazin, schon in einem Trupp). Für einen Gast (Nachbarwehr) den Namen eintippen und **«…» als Gast hinzufügen** wählen – beim Speichern kommt er auch in die Anwesenheit und gilt dort als derselbe Mensch.',
            '**Scan** im Suchfeld liest die Atemschutz-Tags mit der Kamera: die Tags nebeneinander legen, dann **Übernehmen** tippen. Der Knopf fehlt auf Geräten ohne Kamera.',
            '**Eingangsdruck** (bar, nur beim Trupp mit Atemschutz; auf dem Handy «Druck») und **Funkkanal** sind schon ausgefüllt; ein Tipp auf die Zeile ändert den Wert.',
            'Darunter der **Auftrag**: Art (unter Atemschutz Retten, Löschen, Absuchen, Sichern, Erkunden, Anderes; ohne Atemschutz Verkehr, Sanität, Wasserversorgung, Sichern, Bereitstellung, Anderes), **Ziel** in Klartext und **Leitung** (die bereits gezeichneten Leitungen als Schnellwahl, **Nr. …** für eine noch nicht gezeichnete). Die Farbe auf Karte und Plan wird nicht gewählt: sie kommt vom Auftrag oder ist die nächste freie.',
            'Der Auftrag hält niemanden auf: **Trupp anmelden** geht auch ohne ihn. Die Karte trägt dann **«Auftrag offen»**, und ein Tipp darauf öffnet das Formular.',
            'Getippte Angaben bleiben erhalten, wenn das Fenster mit **✕** oder per Klick daneben geschlossen wird – nur **Abbrechen** verwirft sie.',
          ] },
          { kind: 'sub', text: 'Überwachung pro Trupp' },
          { kind: 'list', items: [
            'Die Uhr jedes Trupps zählt **seit letztem Kontakt**: **Kontakt ok** → nach {contactMin} min gelb **Kontakt fällig** → nach weiteren {graceSec} s rot **Überfällig** mit Alarm. Beide Werte legt die Wehr in der Verwaltung fest.',
            '**Kontakt** bestätigt den Funkkontakt und stellt die Uhr zurück.',
            '**Druck** öffnet die Werte: **ein Tipp auf einen Wert speichert sofort** – es gibt kein Bestätigen. Das zählt als Kontakt und wird protokolliert. Falsch getippt? **↶ Rückgängig** nimmt ihn zurück. Am Alarmdruck wird der Druck rot.',
            'Status **Angemeldet → Im Einsatz → Rückzug → Draussen**. Geht ein angemeldeter Trupp hinein, **In den Einsatz** drücken: erst dann läuft die Kontaktuhr. **Rückzug** lässt sich mit **Fortsetzen** widerrufen; **Raus** fragt nach dem Restdruck. Ein Trupp mit dem Status **Draussen** geht mit **Wieder in den Einsatz** (neue Flasche) zurück in die Überwachung – der **Druckverlauf der ersten Ausrückung bleibt dabei erhalten** und steht später vollständig auf dem Rapport.',
            'Trupps mit dem Status **Draussen** werden unter **Draussen** grau angezeigt. In der Ordnung «Wie gesetzt» behalten sie stattdessen ihren Platz.',
            'Ein **entfernter Trupp** verschwindet nur aus der Überwachung: auf dem Rapport steht er weiter, mit allem, was gemessen wurde, und als **«Entfernt»**. Über **Entfernte Trupps** in der Kopfzeile kommt er zurück – der «Rückgängig»-Hinweis ist die schnelle Tür, nicht die einzige.',
            '**Verlauf** je Trupp (ausklappbar) zeigt jeden Kontakt mit Uhrzeit und Druck.',
            'Das **⋯ Mehr** am Fuss der Karte: **Bearbeiten** passt Auftrag / Ziel oder Trupp mitten im Einsatz an, **Platzieren** setzt den Trupp auf die Karte oder einen Plan (danach führt **Auf der Karte zeigen** bzw. **Auf Plan zeigen** zu seinem Marker), dazu Leitung, Sortierung und **Entfernen**.',
            'Wer in einem Trupp ist, lässt sich in der **Anwesenheit** nicht abmelden – ein Tipp auf die Zeile springt stattdessen auf die Karte dieses Trupps und hebt sie kurz hervor.',
            'Überfällige Trupps rücken nach oben, oben erscheint ein Zähler. Die **Glocke** schaltet den Alarm pro Gerät stumm – Ton **und** Benachrichtigung, und nur bis zum Ende dieses Einsatzes. Zeigt sie rot, hat der Browser den Ton nicht freigegeben: antippen. Die Überwachung selbst wird nie stumm. Alles landet im Verlauf.',
            '**Trupps teilen** (der QR neben der Glocke, bei wenig Platz oben unter **Mehr**) bringt die Trupps auch auf ein weiteres Gerät – siehe «Teilen & Präsentieren».',
          ] },
          { kind: 'sub', text: 'Atemschutz-Notfall' },
          { kind: 'list', items: [
            'An einem Trupp, der drin ist, steht die breite Kachel **Notfall**. Sie wird **gedrückt gehalten**, bis sie sich ganz gefüllt hat – ein kurzer Tipp löst nichts aus.',
            'Dann ist der Trupp überall rot, mit eigener Notfall-Uhr und Alarm auf jedem Gerät. Seine Seite nennt, was jetzt zählt: wo er war, letzter Kontakt, letzter Druck, Kanal – und **Sicherungstrupp einsetzen**.',
            'Beendet wird er gleich: **Notfall beendet** gedrückt halten – oder **Raus** melden, das beendet ihn mit. Beides steht im Verlauf und auf dem Rapport; ↶ nimmt es zurück.',
          ] },
        ],
      },
      // ⚠️ Anwesenheit und Mittel fehlten hier bis 18.08. — die zwei Flächen, an denen ein AdF als
      // erstes landet, standen in einer Hilfe mit sechzehn Abschnitten nur nebenbei. Der Tipp-Zyklus
      // der Anwesenheit ist nirgends sonst erklärt.
      {
        id: 'anwesenheit', title: 'Anwesenheit', icon: 'people',
        blocks: [
          { kind: 'lead', text: 'Wer im Einsatz ist, von wann bis wann – die Grundlage für Personalblatt und Stunden. Das Personal kommt aus der Verwaltung; hier wird nur festgehalten, wer heute da ist.' },
          { kind: 'sub', text: 'Erfassen' },
          { kind: 'list', items: [
            'Eine Zeile **antippen** schaltet weiter: **nicht anwesend → anwesend → gegangen → nicht anwesend**. «Anwesend» beginnt beim ersten Mal ab der **Zeit Alarmierung** (getippt wird meist später als angekommen), bei einer Rückkehr ab jetzt.',
            'Jede Zeile hat eine **Bemerkung** («Fahrer TLF», «verletzt, abgelöst 21:40»). Sie beschreibt, was diese Person hier getan hat, und steht auf dem Personalblatt. Wird eine Zeile versehentlich auf «nicht anwesend» gestellt, ist die Bemerkung beim nächsten «anwesend» wieder da.',
            'Die Zeile zeigt, ob jemand **vor Ort** oder im **Magazin** ist. So ist sofort ersichtlich, wer noch nachgezogen werden kann. Sobald sich jemand im Magazin befindet, zeigt die Kopfzeile die Aufteilung.',
            'Steht eine Person nicht auf der Personalliste, gib ihren Namen in die Suche ein und wähle die letzte Zeile **«…» als Gast hinzufügen**. Die Person erhält die Kennzeichnung **Gast**. Diese gilt nur für den betreffenden Einsatz und sagt nichts über die Mitgliedschaft in der Feuerwehr aus.',
            'Wer einem Trupp zugeteilt ist, kann hier nicht abgemeldet werden. Ein Tipp auf die Zeile springt zur Karte des Trupps; dort zuerst **Raus** melden.',
          ] },
          { kind: 'sub', text: 'Korrigieren' },
          { kind: 'list', items: [
            '**Rückgängig / Wiederherstellen** in der Einsatzleiste nimmt den letzten Tipp zurück. Im Verlauf bleiben sowohl der ursprüngliche Tipp als auch die Korrektur nachvollziehbar.',
            'Stimmen die Zeiten nicht, öffnet die **Uhr** in der Zeile die **Erfassten Zeiten** der Person. Dort lassen sich Beginn und Ende korrigieren, auch für einen früheren Zeitraum. Kehrt jemand zurück, wird mit **Wieder da** ein neuer Zeitraum erfasst.',
            'Die drei Ansichten: **Anwesenheit** (wer ist da), **Zeitplan** (wer ist wann verfügbar), **Schichten** (Ablösungen als Bänder).',
          ] },
          { kind: 'note', text: 'Die Anwesenheit kann auch **per QR-Code** erfasst werden, beispielsweise über einen Aushang im Magazin. Einträge vom eigenen Gerät und aus der QR-Erfassung werden im selben Einsatz zusammengeführt.' },
        ],
      },
      {
        id: 'mittel', title: 'Material', icon: 'box',
        blocks: [
          { kind: 'lead', text: 'Was eingesetzt wurde – aus dem Katalog der Wehr oder frei erfasst. Der Rapport druckt daraus die Materialliste.' },
          { kind: 'list', items: [
            'Der **Katalog** stammt aus der Verwaltung und enthält Einheit und Bestand, beispielsweise «auf dem TLF» oder «Pio». Mit **+** wird die Menge erhöht; die Zeile bleibt bestehen.',
            'Die **Suche** zeigt auch, **wo ein Gerät liegt**: das Fahrzeug, das Fach und ein Foto davon – beispielsweise «Ziehfix». Dieselbe Suche steht im Menü unter **Geräte**, auch ohne Einsatz. Beides erscheint, sobald die Feuerwehr ihre Inventarliste geladen hat.',
            '**Anderes Material** erfasst etwas, das der Katalog nicht kennt – Bezeichnung und Menge genügen.',
            'Steht auf der Karte oder auf einem Plan ein Symbol für Material, das noch nicht erfasst ist, erscheint über der Liste der Hinweis **«Gesetzt, aber nicht erfasst»**. Mit **Übernehmen** wird das fehlende Material mit der Quelle aus dem Bestand erfasst. Gibt es mehrere Möglichkeiten, heisst die Schaltfläche **Erfassen …** und öffnet eine Auswahl.',
            'Eine Menge auf **0** zu setzen entfernt die Zeile nicht aus dem Protokoll – der Rapport zeigt, was eingesetzt und was zurückgenommen wurde.',
          ] },
        ],
      },
      {
        id: 'zeitplan', title: 'Zeitplan & Schichten', icon: 'clock',
        blocks: [
          { kind: 'lead', text: 'Die zweite und dritte Ansicht der Anwesenheit: nicht «wer ist da», sondern **wer ist wann verfügbar** – für einen Einsatz, der länger dauert als eine Schicht.' },
          { kind: 'list', items: [
            'Im **Zeitplan** liegt jede Person auf einer eigenen Zeile. Durch Ziehen wird ein Verfügbarkeitsfenster geplant; ein Tipp auf den Namen öffnet die Zeiten zum Eintippen. Der Zeitplan ist eine Planung und erfasst keine Anwesenheit; diese entsteht erst durch die tatsächliche Anmeldung.',
            '**Verfügbar** wird blass gefüllt, **eingeteilt** als Umriss dargestellt. So wird zwischen «könnte eingesetzt werden» und «ist fest eingeplant» unterschieden. Tatsächliche Anwesenheit erscheint darunter grün gefüllt und stammt aus der Anwesenheitserfassung.',
            'Der **Zeitraum** oben bestimmt, wie viele Stunden auf einmal zu sehen sind.',
            'Unter **Schichten** werden dieselben Zeitfenster zu benannten Bändern gruppiert, beispielsweise «Nacht 22–06». Das Anlegen eines Bandes teilt noch niemanden ein; das Löschen einer Zeile entfernt keine Verfügbarkeit.',
            'Beide Ansichten lassen sich über **Drucken** in der Kopfzeile ausgeben: **Verfügbarkeiten** sowie, sobald Schichtbänder vorhanden sind, **Schichtplan**. Die Ausgabe erfolgt als PDF oder direkt über den Stationsdrucker.',
          ] },
        ],
      },
      {
        id: 'checkliste', title: 'Checkliste', icon: 'check',
        blocks: [
          { kind: 'lead', text: 'Eine gemeinsame Liste mit Suche enthält abarbeitbare Aufgaben, taktische Hinweise und Stichworte sowie die Geräteanleitungen der Feuerwehr.' },
          { kind: 'list', items: [
            '**Passend** steht zuoberst: die Einträge zu dem, was im Stichwort des Einsatzes steht.',
            '**Aufgaben** – Einsatz-Checklisten (z. B. FU, Lagerapport) mit Fortschrittsanzeige; Punkte abhaken, Verzweigungen folgen mehrstufigen Abläufen.',
            'Die weiteren Nachschlagegruppen der Feuerwehr lassen sich nach Stichwort durchsuchen. Einträge können Gefahren-Farbcodes und Skizzen enthalten. Auch die Geräteanleitungen sind hier verfügbar.',
          ] },
          { kind: 'lead', text: 'Der Stand bleibt erhalten und wird auf alle Geräte synchronisiert.' },
        ],
      },
      {
        id: 'verlauf', title: 'Verlauf & Eintrag', icon: 'verlauf',
        blocks: [
          { kind: 'lead', text: 'Ein gemeinsames, fortlaufendes Protokoll über Karte und Plan – der Verlauf des Einsatzes.' },
          { kind: 'list', items: [
            '**Eintrag** kurz antippen, um die Texteingabe zu öffnen. Gedrückt halten zeigt **Aufnehmen** und **Foto**; die Auswahl bleibt geöffnet, bis eine Funktion gewählt oder mit **✕** abgebrochen wird. Im geöffneten Eintrag öffnet der **Fotoapparat** die Kamera; die **Büroklammer** daneben hat **Aufnehmen** und **Datei anhängen**.',
            'Ab **einem Buchstaben** werden Namen vorgeschlagen – Personal, Material, Partnerorganisationen, Fahrzeuge und Alarmgruppen, dazu die Posten **EL** und **Stv. EL**. Beim Antippen wird der ganze Name eingesetzt; im Verlauf und auf dem gedruckten Rapport ist er hervorgehoben. Wer den Posten schreibt, bekommt den Namen dazu («EL (Widmer Céline)»), und wer den Namen schreibt, den Posten. Ein eigenes «Von»-Feld gibt es nicht: der Satz sagt schon, wer gemeldet hat.',
            'Sobald der Satz auf einem Namen endet, stehen **→** und **←** als Vorschlag daneben: ein Tipp schreibt den Pfeil, und «EL → Sanität: Patient stabil» liest sich wie das Funkprotokoll, das der Verlauf ist. Auf dem Papier wird daraus «->».',
            'Solange das Feld leer ist, stehen Startchips bereit: zuerst **EL →**, danach bereits in diesem Einsatz verwendete Textbausteine oder, wenn noch keine vorhanden sind, die Vorgaben der Feuerwehr. Die Chips bleiben sichtbar, bis Text eingegeben wird; mehrere Chips lassen sich nacheinander einsetzen.',
            'Wesentliche Aktionen (Symbol gesetzt, Zeichnung erstellt/entfernt …) landen automatisch im Verlauf.',
            '**Rückgängig/Wiederherstellen** gilt für den ganzen Einsatz – Karte, Plan, Trupps, Material, Checkliste, Rapport – und für die **Anwesenheit**: dort nimmt es den letzten Tipp zurück.',
            'Ein Verlaufseintrag mit Ort springt beim Antippen zurück auf die Stelle in Karte oder Plan; Fotos und Sprachnotizen lassen sich direkt im Verlauf öffnen/abspielen.',
            'Ein **Vertipper** lässt sich korrigieren: Zeile antippen, dann **Text bearbeiten**. Das steht bei allem, was jemand selber getippt hat – nicht bei dem, was die App über eine Aktion geschrieben hat («Trupp 2 eingerückt»). Die Zeile trägt danach **Korrigiert HH:MM**; der ursprüngliche Wortlaut bleibt im Protokoll und in der Prüfkette.',
            '**Wiedergabe** – ▶ beim Verlauf, auf dem Telefon an der Zeitleiste – zeigt Karte und Pläne zu einem früheren Zeitpunkt. Währenddessen ist die Bearbeitung gesperrt. In einem laufenden Einsatz öffnet die Wiedergabe bei «Jetzt» und startet beim Abspielen von vorn; in einem abgeschlossenen Einsatz öffnet sie am Anfang.',
            'Noch nicht abgesendeter Text im Eintrag bleibt auch nach einem Neuladen der App erhalten. Nicht abgeschickte Fotos und Sprachnotizen werden nicht übernommen.',
          ] },
          { kind: 'sub', text: 'Pendenzen' },
          { kind: 'list', items: [
            'Der Knopf **Pendenz** neben «Info · Auftrag · Sofortmassnahme» macht aus einem Eintrag eine Pendenz, die offen bleibt, bis sie abgehakt wird. Sein Menü: **Ohne Erinnern**, **Dringend** oder **Keine Pendenz** – und unter **Meldung zu** die offenen Pendenzen, denen der Eintrag als **Meldung** zugeordnet wird.',
            'Offene Pendenzen stehen oben im Verlauf, dringende zuerst, danach die ältesten. Die Zeit zeigt, wann die Pendenz erteilt wurde; ein Tipp darauf zeigt stattdessen ihr Alter. Mit dem Ring links wird die Pendenz erledigt.',
            'Eine Pendenz sammelt **Meldungen**. Ein Tipp auf die Zeile öffnet die Details; dort fügt **Meldung erfassen** eine Meldung hinzu, bei Bedarf mit Sprachnotiz oder Foto. Alle Meldungen stehen unter der Pendenz. Im Verlauf verweist jede Meldung auf den Anfang der zugehörigen Pendenz; ein Tipp springt dorthin.',
            'Eine Pendenz hat standardmässig keine Fälligkeit. Falls eine Erinnerung nötig ist, im selben Menü unter **Pendenz – erinnern in** **10 min**, **30 min**, **60 min** oder **Uhrzeit …** wählen – das macht den Eintrag zugleich zur Pendenz; bei einer **Meldung** setzt oder verschiebt es stattdessen die Erinnerung ihrer Pendenz. Die Zeitauswahl erlaubt die direkte Eingabe oder die Auswahl über Walzen für heute oder einen der nächsten Tage; vergangene Zeitpunkte können nicht übernommen werden. Die Erinnerung bleibt Teil des Eintrags und kann wie jeder andere Eintrag Text, Foto oder Sprachnotiz enthalten. In der Liste steht die Fälligkeit neben der Zeile.',
            'Im Rapport erscheinen Pendenzen unter **«Aufträge / Pendenzen»** mit Was, Wer, Erteilt und Erledigt; nicht erledigte Einträge sind als **offen** gekennzeichnet. Der Abschnitt lässt sich unter **Weitere Druckoptionen** über das ▾ neben dem PDF abwählen. Auf der Tafel zeigt die Seite **«Aufträge / Pendenzen»** denselben Stand.',
            'Eine Partnerorganisation, bei der im Rapport unter **Aufgeboten** eine Zeit steht, erscheint ebenfalls bei den Pendenzen, bis sie da ist. **Vor Ort** trägt die Zeit im Rapport ein; ein Tipp auf den Namen erfasst eine gemeldete Ankunft, korrigiert die Zeit oder hält **Abbestellt** fest.',
          ] },
          { kind: 'note', text: 'Die zuständige Person oder Stelle wird automatisch aus der Beschreibung erkannt und unter **Wer** eingetragen: der erste Name oder Link im Text, den die App erkennt und hervorhebt. Beispielsweise wird bei «Werkhof Oberwil stellt Absperrmaterial» der Werkhof Oberwil übernommen, sofern er als Partnerorganisation erfasst ist.' },
        ],
      },
      {
        id: 'rapport', title: 'Rapport & Abschluss', icon: 'doc',
        blocks: [
          { kind: 'lead', text: 'Der **Einsatzrapport** ist eine eigene Fläche in der Bereichsleiste, nach Material – ein vorausgefülltes Erfassungsblatt, kein Formular von null. Er wird über den ganzen Einsatz hinweg ergänzt, nicht erst am Schluss.' },
          { kind: 'list', only: 'wide', items: [
            'Auf breiten Schirmen steht der Rapport in zwei Spalten, auf grossen Monitoren in drei oder vier: links das **Formular** zum Tippen (Alarmierung, Kurzbericht, Zeiten, Bemerkungen, Rückmeldung ELZ), daneben der **Abgleich** zum Abhaken (Anwesenheit, Material, Partnerorganisationen, Fotos).',
          ] },
          { kind: 'list', only: 'phone', items: [
            'Unten wechselst du zwischen **Bericht**, **Personal & Material** und **Beilagen**.',
          ] },
          { kind: 'list', items: [
            'Unter dem Titel zeigt ein Chip **Kontrolle**, was noch offen ist, beispielsweise «4 offen · 1 Hinweis». Ein Tipp öffnet die Liste dessen, was davon noch offen ist: Kurzbericht, Einsatzleiter, Kontaktperson, Einsatzende, Rückmeldung ELZ, Anwesenheit, Material, Abweichungen. Offene Punkte verhindern den Druck nicht.',
            'Der **Kroki-Ausschnitt** liegt als Feld neben dem Formular: verschieben, zoomen, **Hoch/Quer** und der **Kroki-Stand** – welchen Zeitpunkt das Bild zeigt, mit Strichen dort, wo etwas passiert ist. Gedruckt wird genau das, was auf dem Schirm steht; es gibt keinen Bestätigungsschritt.',
            '**Einsatzrapport (PDF)** (**PDF erstellen**, sobald alles erfasst ist) erstellt den fertigen Rapport serverseitig. Über das ▾ daneben, **Weitere Druckoptionen**, werden die gewünschten Abschnitte ausgewählt, darunter Kroki, Pläne, Gebäude, Atemschutz, Anwesenheit, Material, Einsatzjournal, Aufträge/Pendenzen und Fotos. Dort lassen sich die Beilagen auch als ZIP herunterladen. Das Menü bleibt beim Auswählen geöffnet.',
            'Betreibt die Feuerwehr einen Stationsdrucker, reiht **Drucken** den Rapport dort ein. Eingereiht bedeutet noch nicht gedruckt: Solange der Auftrag wartet, steht unter dem Rapportkopf **Druckauftrag offen** mit **Prüfen** und **Abbrechen**. Erst die Rückmeldung «gedruckt» schliesst den Druckauftrag ab.',
            'Hat die Feuerwehr eigene Formulare hinterlegt, erscheinen diese am Ende des Rapports unter **Formulare & Links**. Mit **Öffnen** wird das Formular aufgerufen; Stichwort, Ort, Datum und Einsatzleiter werden vorausgefüllt, soweit der Link dies unterstützt. Der Haken wird manuell gesetzt, weil die App nicht erkennen kann, ob das Formular übermittelt wurde.',
            'Weist der Datensatz Probleme auf, beispielsweise eine unterbrochene Prüfkette, eine Sprachnotiz ohne Transkript oder ein noch nicht synchronisiertes Foto, zählt der Chip **Kontrolle** diese als Hinweise. Sind keine offenen Punkte oder Hinweise vorhanden, wird der Chip nicht angezeigt.',
            'Kontaktperson, Verursacher und Rückmeldung ELZ haben am Ende der Zeile ein **Entfällt** – für den Fehlalarm oder die Ölspur, wo es sie nicht gibt. Das ist eine Antwort, keine Übergehung: sie wird festgehalten und steht so im Rapport.',
            '**Einsatz abschliessen** beendet den Einsatz und hält die Endzeit fest. Im Rapportkopf steht es, sobald alle Pflichtangaben ausgefüllt sind und der Rapport als PDF oder gedruckt vorliegt; sonst schliesst **Abschliessen** im Menü ab, und der Dialog nennt, was noch fehlt. Danach kann der Rapport nur noch gelesen und unterschrieben werden. Noch nicht synchronisierte Fotos und Sprachnotizen werden vorher übertragen. Ist dies offline nicht möglich, bleiben sie auf dem Gerät gespeichert und werden beim nächsten Öffnen synchronisiert; die Bestätigung nennt die Anzahl.',
            '**Übergabe Einsatzort** (freiwillig): an wen, Telefon, Zeit sowie **Zustand und offene Gefahren**. Ist der Empfänger eingetragen, kann er mit dem Finger unterschreiben. Seine Kopie ist das **Übergabeprotokoll (PDF)** im ▾ neben dem PDF.',
            '**Karte herunterladen (GeoJSON)** im selben ▾ speichert die Zeichen und Zeichnungen der sichtbaren Ebenen als Datei für Zivilschutz, Polizei oder Kanton. Namen auf der Karte stehen in der Datei, Fotos nicht.',
            '**Unterschriften** (freiwillig): Einsatzleiter und Kommandant unterschreiben mit dem Finger – im laufenden wie im abgeschlossenen Einsatz. Ändert sich danach etwas am unterschriebenen Teil, steht die Unterschrift als **ungültig** da; ein Tipp unterschreibt neu.',
            'Über **Teilen** im Menü oder unten im Rapport (am Telefon unter **Beilagen**) entsteht mit **Link erstellen** ein Link auf genau diesen Einsatz. Der Link gewährt ausschliesslich Lesezugriff; weitere Informationen stehen unter **Teilen & Präsentieren**.',
          ] },
          { kind: 'note', text: 'Ein abgeschlossener Einsatz lässt sich **wieder öffnen** – spätere Ergänzungen erscheinen in Verlauf und Rapport als **Nachträge**, nichts geht verloren.' },
        ],
      },
      {
        id: 'links', title: 'Teilen & Präsentieren', icon: 'link',
        blocks: [
          { kind: 'lead', text: '**Teilen** im Menü eines offenen Einsatzes oder der Abschnitt **Teilen** im Rapport (am Telefon unter **Beilagen**) öffnet die Freigabe: wo die Wahl steht, **Einsatz · lesen** wählen; **Link erstellen** erzeugt QR-Code und Adresse. **Link aufheben** macht den Link nach einer Rückfrage ungültig.' },
          { kind: 'list', items: [
            '**Einsatz · lesen** zeigt Karte, Pläne, Verlauf, Fotos und Zeiten. Ein Login ist nicht erforderlich, Änderungen sind nicht möglich. Der Link eignet sich während des Einsatzes für Zentrale, Einsatzleitung oder Nachbarwehr und gilt 90 Tage, auch nach dem Abschluss. Danach mit einem Tipp auf **Link erstellen** einen neuen machen. Im Rapport stehen für den Leser nur die Personen, die beim Einsatz erfasst sind.',
            '**Trupps · bedienen** teilt ausschliesslich die Trupps dieses Einsatzes zur Bedienung auf einem separaten Gerät. Die Funktion ist bei den Trupps unter **Trupps teilen** erreichbar. Alle dort erfassten Angaben erscheinen im Rapport; der Link gilt bis zum Einsatzabschluss.',
            'Wer den QR-Code von **Trupps teilen** öffnet, sieht zuerst eine Seite, die in drei Sätzen sagt, was zu tun ist. Nach **Ich übernehme** steht die Uhrzeit beim KP unter **Trupps teilen**.',
            'Mitarbeiten statt nur ansehen? Auf dem anderen Gerät **anmelden** – ein Link macht niemanden zum Bearbeiter. Im Menü eines Link-Geräts steht dafür **Anmelden**.',
          ] },
          { kind: 'sub', text: 'Präsentieren' },
          { kind: 'list', items: [
            'Mit **Präsentieren** im Menü des offenen Einsatzes, neben **Teilen**, wird die Übertragung sofort gestartet. Wer den Einsatz oder den Leselink geöffnet hat, kann **Folgen** wählen und sieht auf jeder Fläche denselben Ausschnitt wie die präsentierende Person.',
            '**Zeigen** macht aus einem Tipp einen Punkt und aus einem Strich eine Linie, die wieder verblassen – für alle sichtbar, nichts wird gespeichert.',
            '**Beenden** stoppt die Präsentation; **Nicht mehr folgen** gibt den eigenen Bildschirm wieder frei. Läuft bereits eine Präsentation, kann sie **übernommen** werden. Präsentieren benötigt eine Netzwerkverbindung.',
          ] },
        ],
      },
      {
        id: 'erfassung', title: 'Erfassung per QR', icon: 'cam',
        blocks: [
          { kind: 'lead', text: 'Ist die Erfassung in der Verwaltung unter **Verbindungen** aktiviert, öffnet ein QR-Poster im Magazin die Erfassungsansicht ohne Login. Sie ist für Personen vorgesehen, die keinen Zugriff auf das KP-Tablet haben. Ein Einsatz ohne fertigen Rapport bleibt dort einige Tage erfassbar (Vorgabe 14); danach am KP-Tablet nachtragen.' },
          { kind: 'list', items: [
            'Den Einsatz wählen. **Anwesenheit**, **Material**, **Rapport** und **Abschluss** stehen unten am Handy oder links auf dem Tablet.',
            'Neben dem Namen **Magazin** oder **Vor Ort** wählen. Die erste Ankunft zählt ab Alarmzeit. Zum Ändern die Zeit antippen.',
            'Für einen Ortswechsel oder **Gegangen** den Namen antippen. **Wieder da** beginnt einen weiteren Zeitblock. Der Pfeil neben der Anzahl nimmt die letzte Änderung zurück.',
            'Unter **Rapport** stehen auch der Kurzbericht, Alarmierung und Ausrücken, Partnerorganisationen und Fotos. Unter **Abschluss** führt jede offene Angabe zum Feld. Drucken ist auch mit Lücken möglich.',
            'Die Angaben werden in denselben Einsatz wie auf dem KP-Tablet übernommen und zusammengeführt. Bei Abweichungen erscheint ein Hinweis zur Prüfung.',
            'Als Rückfall gibt es das **leere Erfassungsblatt (PDF)** zum Ausdrucken und Nachtragen von Hand: im **Rapport** im ▾ neben dem PDF.',
          ] },
        ],
      },
      {
        id: 'sync', title: 'Mehrgeräte & Offline', icon: 'check',
        blocks: [
          { kind: 'lead', text: 'Alle Geräte sehen denselben Einsatz live.' },
          { kind: 'list', items: [
            'Änderungen werden automatisch synchronisiert. Die Anzeige oben zeigt den aktuellen Stand.',
            'Ändern zwei Geräte verschiedene Angaben am selben Objekt, zum Beispiel Name und Position, bleiben beide. Ändern sie dieselbe Angabe, gilt die später übermittelte, und der Verlauf nennt es. Position, Drehung und Form zählen zusammen als eine Angabe.',
            '**Nur ansehen**: Betrachter sehen die Karte live, ohne die taktischen Werkzeuge.',
          ] },
          { kind: 'sub', text: 'Offline' },
          { kind: 'list', items: [
            'Die installierte App lädt Karte, Pläne, Symbole und Referenzebenen kurz nach dem Öffnen eines Einsatzes automatisch für die Offline-Nutzung. Dabei werden alle eingerichteten Kartenebenen geladen, auch ausgeblendete. Solange ein Einsatz offen ist, startet **Alles für offline laden** unter **Einstellungen › Dieses Gerät** denselben Vorgang von Hand. In den Apps für Telefon und Tablet heisst der Knopf **Jetzt abgleichen**; er steht in **Dieses Gerät** und geht auch ohne Einsatz.',
            'Der in der Verwaltung festgelegte **Offline-Umkreis** bestimmt, wie viel geladen wird, und gilt für alle Geräte.',
            'Unter **Einstellungen › Dieses Gerät** zeigt die App für Karte, Pläne, Symbole, Gefahrgut, Referenzebenen, Personal und Gerätespeicher, was offline bereitsteht. **Wetter** braucht Netz. Gespeicherte Adressen und Objekte lassen sich offline suchen.',
            'Verlässlich offline arbeitet nur die **installierte App**. In einem Browser-Tab kann der Speicher jederzeit gelöscht werden; ausserdem müsste der Tab bis zum nächsten Einsatz geöffnet bleiben.',
            'Ohne Netzwerkverbindung funktionieren alle auf dem Gerät verfügbaren Bereiche weiter: Zeichnen und Symbole, Atemschutz, Anwesenheit, Material, Verlauf und Rapport. Fotos, Dokumente und Sprachnotizen bleiben auf dem Gerät und werden später synchronisiert. Das Rapport-PDF und **Drucken** brauchen Netz.',
            '**Bearbeiter** können auch ohne Netz einen Einsatz oder eine Übung eröffnen. Die anderen Geräte sehen ihn erst, wenn das Netz zurück ist. Den Einsatz bis dahin offen lassen – nur der offene sendet seine Einträge.',
            'Passt ein ohne Netz eröffneter Einsatz in Ort, Zeit und Art (Ernstfall oder Übung) zu einem laufenden, fragt die App vor dem Senden **Ist das derselbe Einsatz?** **Zuordnung prüfen** öffnet den anderen Einsatz (bei mehreren: **Öffnen** beim passenden); dort legt **Klären**, dann **Original als Beilage sichern** deine Einträge zum Nachlesen dazu. **Als eigenen Einsatz synchronisieren** behält beide. Bis zur Antwort bleibt alles auf dem Gerät.',
            'Sobald wieder eine Verbindung besteht, werden ausstehende Änderungen automatisch synchronisiert und mit den anderen Geräten zusammengeführt. Die Anzeige oben weist auf noch ausstehende Daten hin.',
          ] },
        ],
      },
      {
        id: 'bedienung', title: 'Bedienung & Tag/Nacht', icon: 'move',
        blocks: [
          { kind: 'sub', text: 'Tippen & Ziehen (Touch/iPad)' },
          { kind: 'list', items: [
            'Ein Finger verschiebt die Karte oder den Plan; mit zwei Fingern wird gezoomt.',
            'Kehrt die App aus dem Hintergrund zurück, ist kein Werkzeug mehr aktiv. Bei einer begonnenen Zeichnung fragt die App, ob sie beibehalten werden soll.',
            'Auch mit einem Finger lässt sich zoomen: Doppeltippen zoomt hinein. Für stufenloses Zoomen tippen, erneut drücken und ziehen: nach unten zum Vergrössern, nach oben zum Verkleinern.',
            'Das funktioniert auf der Karte und auf Plänen, solange **Auswahl** aktiv ist.',
            'Ein aktives Werkzeug hat Vorrang: Bei Punkt-, Hinzufügen-, Notiz- und Kreiswerkzeugen wird jeder Tipp vom Werkzeug verwendet. Bei **Messen** bleibt das stufenlose Zoomen verfügbar, bei **Freihand** das Doppeltippen, bei **Mehrfach** beides.',
            'Mit zwei Fingern kann jederzeit gezoomt werden. Linien und Flächen im Punkte-Modus werden mit ✓ abgeschlossen, nicht durch Doppeltippen.',
            'Ein erneuter Tipp auf **Auswahl** schaltet auf **Mehrfach**. Mit einem aufgezogenen Rahmen lassen sich mehrere Objekte auswählen.',
            'Zum Verschieben zuerst ein Objekt auswählen und anschliessend ziehen. Wird auf einem nicht ausgewählten Objekt gezogen, verschiebt sich stattdessen die Karte.',
            'Linien, Flächen und Kreise werden am Griff ✥ verschoben. Mit **Duplizieren** in der Auswahlleiste lässt sich ein einzelnes ausgewähltes Objekt kopieren.',
            'Einen Mess-, Linien- oder Flächenpunkt **gedrückt halten**, bis der Ring zu ist, entfernt ihn; das **+** in der Mitte einer Strecke fügt einen ein.',
          ] },
          { kind: 'sub', text: 'Maus', only: 'keyboard' },
          { kind: 'list', only: 'keyboard', items: [
            'Scrollen zoomt; **Rechtsklick** auf einen Mess-, Linien- oder Flächenpunkt entfernt ihn.',
          ] },
          { kind: 'list', only: 'large', items: [
            '**Grosser Monitor:** Ist auf einem 4K-Monitor alles zu klein, macht der Browser-Zoom die ganze App grösser – 150 % passt meistens ([[Ctrl]] [[+]], am Mac [[⌘]] [[+]]).',
          ] },
          { kind: 'sub', text: 'Tasten', only: 'keyboard' },
          { kind: 'list', only: 'keyboard', items: [
            '[[Esc]] nimmt eine Schicht zurück – Werkzeug, offenes Panel, Auswahl (die ganze Reihenfolge unter **Tastaturkürzel**).',
            '[[Entf]] / [[Backspace]] löscht die Auswahl (nicht beim Tippen in ein Feld).',
          ] },
          { kind: 'sub', text: 'Beschriftete Leisten' },
          { kind: 'lead', text: 'Unter **Einstellungen** ([[⌘]] / Cmd + [[,]]) › **Beschriftung der Werkzeugleisten** kann zwischen **An** und **Aus** gewählt werden.' },
          { kind: 'list', items: [
            '**An:** Zeigt unter jedem Symbol seine Bezeichnung – in der linken und rechten Werkzeugleiste, in der Leiste des gewählten Werkzeugs sowie in der Ansichtsleiste unten rechts. Die Werkzeugleisten werden dadurch etwas breiter. Ein zusätzliches Ausklappen ist nicht nötig.',
            '**Aus:** Zeigt nur die Symbole. Über **Ausklappen** werden die Bezeichnungen eingeblendet, solange die Leiste geöffnet ist.',
            'Auf allen Geräten ist **An** standardmässig aktiviert.',
          ] },
          { kind: 'lead', text: 'Bei allen anderen Schaltflächen, die nur ein Symbol zeigen, blendet langes Drücken die Bezeichnung ein. Auf Touch-Geräten wird dies kurz durch eine Vibration bestätigt. Beim Loslassen wird die Schaltfläche nicht ausgelöst. Mit der Maus genügt es, den Zeiger darüberzuhalten.' },
          { kind: 'sub', text: 'Tag / Nacht' },
          { kind: 'lead', text: 'Unter **Einstellungen** ([[⌘]] / Cmd + [[,]]) › **Farbschema** stehen vier Optionen zur Wahl:' },
          { kind: 'list', items: [
            '**Automatisch:** Passt das Farbschema dem Tageslicht an.',
            '**Gerät:** Übernimmt den Hell- oder Dunkelmodus des Geräts.',
            '**Tag:** Verwendet dauerhaft das helle Farbschema.',
            '**Nacht:** Verwendet dauerhaft das dunkle Farbschema.',
          ] },
          { kind: 'lead', text: 'Der Nachtmodus dämpft die Darstellung der Karte und der Benutzeroberfläche für den Einsatz in dunkler Umgebung.' },
        ],
      },
      // Die Stationsdaten stehen hier, weil die zwei Regeln der Arbeitsmappe sonst nur in einer
      // Anleitung für Selbst-Betreiber stünden – und wer gleich die Mannschaft überschreibt,
      // liest die nicht. Kurz gehalten: die Verwaltung erklärt sich auf ihren eigenen Seiten,
      // hier steht das, was man vorher wissen muss.
      {
        id: 'verwaltung', title: 'Verwaltung & Stationsdaten', icon: 'gear',
        blocks: [
          { kind: 'lead', text: 'In der Verwaltung werden die Daten der Feuerwehr wie Personal, Dienstgrade, Fahrzeuge, Material, Kartenebenen, Objektpläne und Checklisten verwaltet. Der Zugriff erfolgt über einen eigenen Adminschlüssel, unabhängig von den Einsatz-PINs. Die Verwaltung öffnet sich im Browser: die Adresse der Station, dahinter **/admin**.' },
          { kind: 'sub', text: 'Die Arbeitsmappe (Excel)' },
          { kind: 'list', items: [
            'Im Bereich **Objekte & Vorlagen** unter **Arbeitsmappe** lassen sich die Listen der Feuerwehr als Excel-Datei herunterladen, mit einem geeigneten Tabellenkalkulationsprogramm bearbeiten und wieder hochladen. Die Arbeitsmappe enthält acht Tabellenblätter: Personal, Dienstgrade, Fahrzeuge, Mittel, Mittel-Bestände, Quellen, Partnerorganisationen und Symbolfelder.',
            'Vor dem Import zeigt eine Vorschau für jedes Tabellenblatt, welche Einträge neu angelegt, geändert oder entfernt werden. Abgelehnte Zeilen werden mit dem jeweiligen Tabellenblatt und der Zeilennummer angezeigt; solange eine Zeile abgelehnt ist, wird nichts übernommen, auch die übrigen Zeilen nicht. Erst nach der Bestätigung werden die Änderungen übernommen. Mit **Abbrechen** bleibt der bisherige Datenbestand unverändert.',
            'Wird eine Arbeitsmappe unverändert erneut hochgeladen, werden keine Änderungen vorgenommen. Die heruntergeladene Arbeitsmappe dient gleichzeitig als aktuelle Vorlage für spätere Anpassungen und kann auch zur Kontrolle der vorhandenen Daten verwendet werden.',
          ] },
          { kind: 'note', text: '**Ein fehlendes Blatt ist kein leeres Blatt.** Ein Blatt ganz aus der Datei zu löschen lässt diese Liste unverändert. Nur die Zeilen zu löschen und die Titelzeile stehen zu lassen leert sie – genau so leert man eine Liste absichtlich.' },
          { kind: 'note', text: '**«Fehlt» heisst zweierlei.** Eine Person, die im Blatt «Personal» fehlt, wird **deaktiviert** und nie gelöscht – abgeschlossene Einsätze lösen ihren Namen über diese Zeile auf. Eine Kennung, die in einer der anderen Listen fehlt, wird **entfernt**. Die Vorschau benennt beides mit genau diesen Wörtern und zählt es nicht nur.' },
          { kind: 'sub', text: 'Wenn doch etwas schiefgeht' },
          { kind: 'list', items: [
            'Bei jeder Änderung an den Konfigurationslisten wird der vorherige Stand automatisch gesichert. Im Bereich **Sicherung** unter **Letzte Änderungen** werden diese Versionen mit Zeitstempel angezeigt und können bei Bedarf wiederhergestellt werden. Dies gilt unabhängig davon, ob die Änderung über ein Formular, die Arbeitsmappe oder das Terminal vorgenommen wurde.',
            'Änderungen am Personal werden nicht unter **Letzte Änderungen** angezeigt, da Personen als eigenständige Einträge verwaltet werden.',
            'Ein Import, der ausschliesslich das Tabellenblatt **Personal** betrifft, erstellt deshalb keine wiederherstellbare Version in diesem Bereich.',
            'Beim Import werden Personen nicht gelöscht, sondern deaktiviert. Eine Deaktivierung lässt sich durch erneutes Aktivieren rückgängig machen.',
            'Soll die gesamte Personalliste auf einen früheren Stand zurückgesetzt werden, kann dafür die vor dem Import heruntergeladene Arbeitsmappe verwendet werden.',
            'Die Arbeitsmappe enthält nur die darin aufgeführten Daten und ist deshalb keine vollständige Sicherung. Eine vollständige Datensicherung kann im Bereich **Sicherung** als JSON-Datei exportiert werden.',
          ] },
        ],
      },
    ] as HelpSection[],
    // «Lernen» (lib/lernen, 04.12.2026): the line under a section's title that opens its clip on
    // the Lern-Clips site – «Video: Trupp anmelden · 1:33 ↗». `clip` leads it; the title (German,
    // the site's own) and the length follow. Other languages say the video is German.
    clip: 'Video:',
  },
} as const
