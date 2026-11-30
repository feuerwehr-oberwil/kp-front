// German copy · the «Funktionen & Hilfe» overlay.
// One slice of the canonical `de` catalogue, assembled in ../de.ts — read the rules at the
// top of that file before adding or renaming a key here.

// Help overlay content model (authored as data so it bundles offline, no markdown dep).
// Inline markup in `lead`/`sub`/list items: **bold** for emphasis, [[Key]] for keyboard chips.
// `only` (29.09.2026) — a block or section that describes ONE kind of device: 'phone' (the two
// bars at the bottom), 'wide' (the rails left and right), 'keyboard' (shortcuts, mouse: never on
// a phone, nor on a touch-only tablet). Help that describes the tablet on a phone contradicts the
// screen it is read on. Absent = every device. See HelpOverlay · helpDevice.
export type HelpOnly = 'phone' | 'wide' | 'keyboard'
export type HelpBlock =
  | { kind: 'intro' } // the per-station helpIntro (or introFallback)
  | { kind: 'lead'; text: string; only?: HelpOnly }
  | { kind: 'sub'; text: string; only?: HelpOnly }
  | { kind: 'note'; text: string; only?: HelpOnly }
  | { kind: 'list'; items: string[]; only?: HelpOnly }
export interface HelpSection { id: string; title: string; icon: string; blocks: HelpBlock[]; only?: HelpOnly }

export const helpCopy = {
  help: {
    menu: 'Funktionen & Hilfe',
    title: 'Was kann KP Front?',
    contents: 'Inhalt',
    close: 'Schliessen',
    // The help is long and gets opened during an Einsatz with a concrete question, not to be
    // read — the search filters the table of contents AND the sections (on a phone there is no
    // table of contents, so filtering the sections is the whole search there).
    search: 'Hilfe durchsuchen …',
    searchHint: 'Anderes Stichwort versuchen – gesucht wird in Überschriften und Text.',
    // Fallback intro when the station has not configured a helpIntro of its own.
    introFallback: 'KP Front ist die digitale Lage- und Einsatzführung deiner Feuerwehr: taktische Karte, Objektpläne, Atemschutzüberwachung und ein gemeinsames Verlaufsprotokoll – alles live auf mehreren Geräten gleichzeitig.',
    // Content of the help sections. Inline markup: **bold** for emphasis, [[Taste]] for
    // keyboard chips. blocks: lead/sub/list/note are rendered in HelpOverlay.
    sections: [
      {
        id: 'ueberblick', title: 'Überblick', icon: 'info',
        blocks: [
          { kind: 'intro' },
          { kind: 'sub', text: 'Die Arbeitsbereiche (linke Leiste)', only: 'wide' },
          { kind: 'sub', text: 'Die Arbeitsbereiche (Leiste unten)', only: 'phone' },
          { kind: 'list', items: [
            '**Karte** – die taktische Karte mit Symbolen, Linien, Flächen und den Werkleitungs-Ebenen.',
            '**Pläne** – Module und Gebäudeansichten dieser Wehr als taktische Arbeitsflächen, geschossweise.',
            '**Checkliste** – abarbeitbare Einsatz-Checklisten.',
            '**Trupps** – Überwachung der eingesetzten Trupps mit Zeit und Druck, mit und ohne Atemschutz.',
            '**Anwesenheit** – wer im Einsatz ist, mit Zeiten und Bemerkung; auch Gäste von ausserhalb der Personalliste.',
            '**Material** – was eingesetzt wurde, aus dem Katalog oder frei erfasst.',
            '**Rapport** – der Einsatzrapport: ein vorausgefülltes Formular, das über den ganzen Einsatz hinweg ergänzt und am Schluss gedruckt wird.',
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
            'Ohne Netz ist keine Anmeldung möglich – ein angemeldetes Gerät öffnet gespeicherte Einsätze aber auch offline.',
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
            'Das Feld oben sucht **Adressen und Objekte**. Ein Treffer öffnet seine Angaben: Gefahren, Hydranten in der Nähe und die **Objektpläne**.',
            'Jedes Objekt ist mit seinen Gebäuden auf der Karte umrandet und trägt seinen Namen; antippen öffnet es. Ein anderes Gebäude antippen zeigt, was das Register darüber weiss.',
            'Die Pläne des gewählten Objekts stehen in der linken Leiste und öffnen sich im selben Planleser wie im Einsatz – nur zum Lesen. Der Knopf unten links führt zurück zum Objekt.',
          ], only: 'wide' },
          { kind: 'list', items: [
            'Die Suche oben rechts findet **Adressen und Objekte**. Ein Treffer öffnet seine Angaben: Gefahren, Hydranten in der Nähe und die **Objektpläne**.',
            'Jedes Objekt ist mit seinen Gebäuden auf der Karte umrandet und trägt seinen Namen; antippen öffnet es. Ein anderes Gebäude antippen zeigt, was das Register darüber weiss.',
            'Die Pläne stehen als Zeilen in den Angaben des Objekts und öffnen sich im selben Planleser wie im Einsatz – nur zum Lesen. «Zurück» unten führt zur Karte.',
          ], only: 'phone' },
          { kind: 'list', items: [
            '**Objektbesuch** und **Melden** in den Angaben starten die Erfassung, wo die Wehr sie eingerichtet hat.',
          ] },
          { kind: 'sub', text: 'Werkzeuge' },
          { kind: 'list', items: [
            '**Punkt setzen** – ein Punkt mit Adresse und Koordinaten (LV95 + WGS84) zum Kopieren. Langes Drücken auf die freie Karte setzt ihn ebenso – am Telefon ist das der einzige Weg.',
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
            'Zuoberst der offene Einsatz: **Bearbeiten** (die Einsatzdaten), **Abschliessen** mit der Zahl dessen, was noch offen ist, und **Teilen**.',
            'Darunter die anderen laufenden Einsätze – antippen wechselt. Laufen mehrere, zeigt der Einsatz oben ein **+N**.',
            '**Neuer Alarm** – ein eingegangener Alarm, der noch kein Einsatz ist: **Öffnen** eröffnet ihn. Das **✕** blendet nur die Meldung auf diesem Gerät aus; in **Einsätze** bleibt er mit der Glocke stehen, bis ihn jemand öffnet. Ein ausgeblendetes **Alarm aktualisiert** holt **Zeigen** im Einsatzmenü zurück.',
            '**Einsatz eröffnen** – ein Einsatz von Hand, ohne Alarm. Die erste Frage ist **Ernstfall | Übung**, danach Ort (Objekt, Adresse oder auf der Karte) und Stichwort. Halb Getipptes bleibt stehen, auch wenn die App neu lädt.',
            '**Alle Einsätze** – auch die abgeschlossenen: antippen öffnet zum Lesen, **Wieder öffnen** zum Ergänzen.',
            '**Einsatz verlassen** – zurück zur Karte; der Einsatz läuft weiter.',
            '**Einsatz abschliessen** schliesst den laufenden Einsatz ab – derselbe Dialog wie im Rapport, mit derselben Liste dessen, was noch offen ist. Gibt es weder ein PDF noch einen fertigen Druck, steht **Rapport noch nicht erstellt** zuoberst – auch wieder, wenn danach etwas am Rapport geändert wurde; **Trotzdem abschliessen** geht.',
          ] },
          { kind: 'sub', text: 'Übung' },
          { kind: 'list', items: [
            'Eine Übung ist ein Einsatz wie jeder andere – alles funktioniert gleich. Sie zählt nicht zur Einsatzstatistik und steht schraffiert und mit dem Wort «Übung» in der Leiste.',
            'Eröffnen: **Einsatz eröffnen** › **Übung** – der Knopf heisst dann **Übung eröffnen**. Ein laufender Einsatz wird über **Bearbeiten** zur Übung oder zurück.',
            'Löschen lässt sich in **Alle Einsätze** nur eine abgeschlossene Übung, die von Anfang an eine war. Alle anderen löscht die Verwaltung.',
          ] },
        ],
      },
      {
        id: 'alarme', title: 'Alarme auf diesem Gerät', icon: 'bell',
        blocks: [
          { kind: 'lead', text: 'Ein neuer Alarm weckt jedes Gerät, das mit einem **Bearbeiter**-Konto angemeldet ist und Alarme erlaubt – als «Neuer Einsatz», auch wenn die App zu ist.' },
          { kind: 'list', items: [
            'Ob dieses Gerät bereit ist, sagt **Einstellungen › Dieses Gerät** mit **Alarm bereit**: als App installiert, Benachrichtigung erlaubt, Alarm-Abo, Anmeldung. Was fehlt, steht offen da, mit dem Knopf dazu; **Testalarm** prüft den ganzen Weg.',
            'Konten für **Einsatzleiter** und **Betrachter** weckt «Neuer Einsatz» nicht – unter «Alarm bereit» sagt es die Zeile **Konto**.',
            '**Atemschutz**-Alarme (überfällig, Alarmdruck, Notfall) klingen auf jedem Gerät, das den Einsatz offen hat, mit jedem Konto.',
            '**Keine Alarme auf diesem Gerät** schaltet sie hier ab; **Einschalten** wieder an.',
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
            'Die **Bereichsleiste** ganz unten hat fünf Felder: Karte, Pläne, Checkliste, Trupps und Rapport. **Pläne** und **Rapport** stehen für mehrere Seiten (Rapport, Anwesenheit, Material): das Feld nochmals antippen oder gedrückt halten öffnet die Auswahl.',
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
            'Der runde Knopf unten rechts ist **Eintrag**.',
          ] },
          { kind: 'sub', text: 'Meldeleiste' },
          { kind: 'list', items: [
            'Direkt unter der Einsatzleiste liegt **ein** Streifen für alles, was ansteht und liegen bleibt, bis jemand etwas tut: ein überfälliger Atemschutztrupp, ein neuer Alarm, eine fällige Erinnerung, ungeprüfte Alarmangaben, ein bereitstehendes Update. Jede Meldung ist eine Zeile untereinander – keine Karten mehr, die sich gegenseitig verdecken.',
            'Die Reihenfolge ist fest, nicht nach Eingang: zuerst der **Atemschutz**, dann der **Alarm**, dann die **Erinnerung**. Was auf jemanden wartet, steht immer über dem, was von selbst wieder verschwindet.',
            'Es wirken nur die beschrifteten Knöpfe, das **✕** und – wo die Meldung einen Ort hat – ihr **Titel**. Ein Tipp irgendwo sonst auf die Zeile tut nichts: Lesen darf nicht dasselbe sein wie Handeln. Steht nichts an, ist der Streifen gar nicht da.',
          ] },
          { kind: 'sub', text: 'Rechte Werkzeugleiste', only: 'wide' },
          { kind: 'list', items: [
            'Die Zeichen- und Platzierwerkzeuge.',
            'Darunter, in der Ecke unten rechts, die **Ansichtsleiste** – immer sichtbar, auch wenn die Werkzeuge scrollen: auf der Karte **Ebenen** und **Ansichten** (der Kompass), im Plan **Einpassen** und der Nordpfeil; mit der Maus dazu **−** und **+**.',
          ], only: 'wide' },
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
            '[[⌘]] [[[]] / [[⌘]] [[]]] blättert Schritt für Schritt durch alle Bereiche (auch Umgebung und Gebäude, die keine Nummer haben).',
          ] },
          { kind: 'sub', text: 'Werkzeuge (Karte & Plan gleich)' },
          { kind: 'list', items: [
            '[[V]] Auswahl · [[W]] Mehrfach wählen · [[S]] Symbol · [[L]] Linie · [[F]] Fläche · [[U]] Umkreis · [[N]] Notiz · [[T]] Trupp · [[D]] Messen.',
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
            '**Ansichten** – der Kompass (unten rechts, am Telefon in der Werkzeugleiste neben Ebenen) – hat **Nach Norden** (nur wenn die Karte gedreht ist), **Einpassen**, **Mein Standort**, **Koordinaten abgreifen** und die gespeicherten Ansichten; mit der Maus stehen **−** und **+** daneben. Beim Abgreifen auf die Karte tippen, um einen Punkt (LV95 + WGS84) festzuhalten.',
            '**Wetter** steht laufend in der Einsatzleiste: Temperatur, ein Pfeil in die Richtung, in die der Wind zieht, und seine Stärke – die Ausbreitungsrichtung auf einen Blick. Ein Tipp zeigt Böen und Richtung in Grad.',
            '**Fahrzeuge** erscheinen live per GPS (Name + Ausrichtung), die eigene Position als ruhiger blauer Punkt.',
            '**Gebäude-Info** unten links nennt, was das Gebäude am Einsatzort an Gefahren hat (⚠ Gas · PV) – die Zahl daneben zählt die Sofortmassnahmen – und öffnet den Steckbrief: Gefahren, **Sofortmassnahmen** und Bemerkungen zuoberst, darunter die Register-Angaben. Beim ersten Öffnen des Einsatzes auf diesem Gerät geht er von selbst auf, damit er gelesen wird – die Karte bleibt bedienbar. ✕ schliesst ihn; danach öffnet ihn der Chip. Bei einem anderen Einsatzort oder Objekt mit Inhalt erscheint er nochmals.',
          ] },
        ],
      },
      {
        id: 'ebenen', title: 'Ebenen & Daten', icon: 'layers',
        blocks: [
          { kind: 'lead', text: 'Über **Ebenen** blendest du die Werkleitungs- und Gefahren-Daten ein – geordnet nach Typ.' },
          { kind: 'list', items: [
            '**Inhalte** – Taktische Zeichen, Fahrzeuge, Fahrzeugspuren, Personen (live), Skizzen & Notizen. Ist eine davon ausgeblendet, trägt der Knopf **Ebenen** einen Punkt.',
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
            '**Absperrkreis** – von der Mitte zum Rand ziehen setzt den Radius in Metern (Füllung einstellbar).',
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
            'Mit **Linie** der Strasse entlang zeichnen, **von der Quelle zum Einsatzort** – das Wasser läuft vom ersten zum letzten Punkt. Die Leitung antippen, **Vermessung** öffnen und **Wassertransport berechnen** tippen.',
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
            '**Massstab** – unter **Messen** «Massstab» wählen (oder in der Zeile **Massstab** hinter dem Objekt-Chip kalibrieren), die Schritte stehen unten von selbst: die zwei Enden des gedruckten Massstabs antippen, dann die reale Länge eingeben; **Abbrechen** beendet es. Danach zeigen Linien, Flächen und **Messen** echte Meter. Auf einem Plan ohne Massstab beginnt **Messen** damit – das Feld ist leer, bis eine Länge eingetippt ist, danach misst **Strecke**, und **Rückgängig** nimmt eine falsche Kalibrierung zurück.',
            'Ein Blatt, das mit der Karte **verknüpft** ist, misst schon von selbst – ebenso der Geschoss-Stapel des Gebäudes, der seine Grösse aus dem Grundriss kennt. Dort sagt die Zeile **Massstab** hinter dem Objekt-Chip, woher er kommt. Von Hand kalibriert wird nur, was nicht verknüpft ist.',
            '**Schnelle Handnotiz?** Der Plan ist die Skizzenfläche: frei zeichnen, durchstreichen, kritzeln. Die Karte bleibt strukturiert (Symbole, Linien, Notizen), damit Rapport und Verlauf sauber bleiben.',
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
          { kind: 'note', text: '**Gebäude** ist EINE Kachel in der Bereichsleiste: solange keines gewählt ist (Umriss-Symbol), zeigt sie die Gebäudeumrisse live von OpenStreetMap – Gebäude antippen, übernehmen, und aus der Kachel wird der Geschoss-Stapel. Hat der Einsatz einen Ort, ist das Gebäude dort schon markiert – prüfen und übernehmen genügt. Unten links führt «Anderes Gebäude wählen» zurück zur Auswahl. **Modul 6** (Geschosspläne) ist standardmässig ein reiner Blätter-/Zoom-Betrachter – annotiert wird auf dem Geschoss-Stapel des Gebäudes, nicht auf dem Modul-6-PDF. Ob ein Modul Betrachter ist, steht in der Modul-Konfiguration dieser Wehr.' },
          { kind: 'note', text: '**Wie herum steht das Gebäude?** Ein Tipp auf den **Nordpfeil** des Geschoss-Stapels (in der Ansichtsleiste) öffnet das kleine Fenster «Gebäude drehen»: ein Regler **Drehung** mit Vorschau, dazu **Norden oben** und **Auf Längsachse drehen** als je ein Tipp. Der Umriss dreht sich mit, die Markierungen bleiben, wo sie am Gebäude liegen – und die gedruckten Geschossseiten zeigen den eingestellten Winkel.' },
        ],
      },
      {
        id: 'atemschutz', title: 'Trupps & Atemschutz\u00ADüberwachung', icon: 'stopwatch',
        blocks: [
          { kind: 'lead', text: 'Lückenlose Überwachung jedes Atemschutztrupps nach FKS – das Sicherheitssignal ist die **Zeit seit dem letzten Funkkontakt**, nicht eine geschätzte Restzeit.' },
          { kind: 'sub', text: 'Trupp anmelden' },
          { kind: 'list', items: [
            '**Wer geht rein**: drei Slots, der oberste ist der **GF** – die ganze Zeile antippen macht jemanden zum Gruppenführer, das **✕** entfernt ihn. Ein grösserer Trupp hängt einfach weitere Zeilen an.',
            'Über die **Personensuche** wird das ganze Personal gefunden, nicht nur die Anwesenden; neben jedem Namen steht, was dagegen spricht (nicht anwesend, Magazin, schon in einem Trupp). **(+)** erfasst einen Gast (Nachbarwehr) – der landet zugleich in der Anwesenheit und gilt dort als derselbe Mensch.',
            '**Eingangsdruck** (bar) und **Funkkanal** stehen rechts daneben.',
            'Darunter der **Auftrag**: Art (unter Atemschutz Retten, Löschen, Absuchen, Sichern, Erkunden, Anderes; ohne Atemschutz Verkehr, Sanität, Wasserversorgung, Sichern, Bereitstellung, Anderes), **Ziel / Ort** in Klartext, **Leitung Nr.** (die bereits gezeichneten Leitungen stehen als Schnellwahl daneben) und die **Farbe** auf Karte und Plan.',
            'Der Auftrag hält niemanden auf: **Trupp anmelden** geht auch ohne ihn. Die Karte trägt dann **«Auftrag offen»**, und ein Tipp darauf öffnet das Formular.',
            'Getippte Angaben bleiben erhalten, wenn das Fenster mit **✕** oder per Klick daneben geschlossen wird – nur **Abbrechen** verwirft sie.',
          ] },
          { kind: 'sub', text: 'Überwachung pro Trupp' },
          { kind: 'list', items: [
            'Die Uhr jedes Trupps zählt **seit letztem Kontakt**: **Kontakt ok** → nach {contactMin} min gelb **Kontakt fällig** → nach weiteren {graceSec} s rot **Überfällig** mit Alarm. Beide Werte legt die Wehr in der Verwaltung fest.',
            '**Kontakt** bestätigt den Funkkontakt und stellt die Uhr zurück.',
            '**Druck** öffnet die Werte: **ein Tipp auf einen Wert speichert sofort** – es gibt kein Bestätigen. Das zählt als Kontakt und wird protokolliert. Falsch getippt? **↶ Rückgängig** nimmt ihn zurück. Am Alarmdruck wird der Druck rot.',
            'Status **Angemeldet → Im Einsatz → Rückzug → Draussen**. **Rückzug** lässt sich mit **Fortsetzen** widerrufen; **Raus** fragt nach dem Restdruck. Ein draussener Trupp geht mit **Wieder in den Einsatz** (neue Flasche) zurück in die Überwachung – der **Druckverlauf der ersten Ausrückung bleibt dabei erhalten** und steht später vollständig auf dem Rapport.',
            'Draussene Trupps stehen grau unter **Draussen**. In der Ordnung «Wie gesetzt» behalten sie stattdessen ihren Platz.',
            'Ein **entfernter Trupp** verschwindet nur aus der Überwachung: auf dem Rapport steht er weiter, mit allem, was gemessen wurde, und als **«Entfernt»**. Über **Entfernte Trupps** in der Kopfzeile kommt er zurück – der «Rückgängig»-Hinweis ist die schnelle Tür, nicht die einzige.',
            '**Verlauf** je Trupp (ausklappbar) zeigt jeden Kontakt mit Uhrzeit und Druck.',
            'Das **⋯** am Fuss der Karte: **Bearbeiten** passt Auftrag / Ziel oder Trupp mitten im Einsatz an, **Platzieren** setzt den Trupp auf Karte oder Plan (danach **Auf Plan zeigen**), dazu Leitung, Sortierung und **Entfernen**.',
            'Wer in einem Trupp ist, lässt sich in der **Anwesenheit** nicht abmelden – ein Tipp auf die Zeile springt stattdessen auf die Karte dieses Trupps und hebt sie kurz hervor.',
            'Überfällige Trupps rücken nach oben, oben erscheint ein Zähler. Die **Glocke** schaltet den Alarm pro Gerät stumm – Ton **und** Benachrichtigung, und nur bis zum Ende dieses Einsatzes. Zeigt sie rot, hat der Browser den Ton nicht freigegeben: antippen. Die Überwachung selbst wird nie stumm. Alles landet im Verlauf.',
            '**Trupps teilen** (der QR neben der Glocke) bringt die Trupps auch auf ein weiteres Gerät – siehe «Teilen & Präsentieren».',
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
            'Eine Zeile **antippen** schaltet weiter: **frei → anwesend → gegangen → frei**. «Anwesend» beginnt beim ersten Mal ab der **Zeit Alarmierung** (getippt wird meist später als angekommen), bei einer Rückkehr ab jetzt.',
            'Jede Zeile hat eine **Bemerkung** («Fahrer TLF», «verletzt, abgelöst 21:40»). Sie beschreibt, was diese Person hier getan hat, und steht auf dem Personalblatt. Wird eine Zeile versehentlich auf «frei» gestellt, ist die Bemerkung beim nächsten «anwesend» wieder da.',
            'Wer **vor Ort** oder im **Magazin** ist, steht als Paar in der Zeile – die Antwort auf «wen könnte ich noch nachziehen». In der Kopfzeile steht die Aufteilung, sobald jemand im Magazin ist.',
            'Wer nicht auf der Personalliste steht (Nachbarwehr, Gast): den Namen in die Suche tippen, die letzte Zeile heisst dann **«…» als Gast hinzufügen**. Die Person trägt das Zeichen **Gast** – eine Aussage über diesen Einsatz, nicht über die Mitgliedschaft der Wehr.',
            'Wer **in einem Trupp** ist, lässt sich hier nicht abmelden – ein Tipp springt stattdessen auf die Karte des Trupps; dort zuerst **Raus** melden.',
          ] },
          { kind: 'sub', text: 'Korrigieren' },
          { kind: 'list', items: [
            '**Rückgängig / Wiederherstellen** in der Einsatzleiste nimmt den letzten Tipp zurück. Der Verlauf behält beides: den Tipp und die Korrektur.',
            'Zeiten stimmen nicht? Die **Uhr** in der Zeile öffnet die **Erfassten Zeiten** der Person: von/bis korrigieren, auch für eine frühere Zeit, wenn jemand zweimal da war. Wer zurückkommt, bekommt mit **Wieder da** eine neue Zeit.',
            'Die drei Ansichten oben: **Anwesenheit** (wer ist da), **Zeitplan** (wer ist wann verfügbar), **Schichten** (Ablösungen als Bänder).',
          ] },
          { kind: 'note', text: 'Die Erfassung läuft auch **per QR** (Aushang am Magazin): wer sich dort einträgt, erscheint hier – und beide Seiten dürfen dieselbe Person anfassen, ohne dass etwas verloren geht.' },
        ],
      },
      {
        id: 'mittel', title: 'Material', icon: 'box',
        blocks: [
          { kind: 'lead', text: 'Was eingesetzt wurde – aus dem Katalog der Wehr oder frei erfasst. Der Rapport druckt daraus die Materialliste.' },
          { kind: 'list', items: [
            'Der **Katalog** kommt aus der Verwaltung, mit Einheit und Bestand («auf dem TLF», «Pio»). **+** erhöht die Menge, die Zeile bleibt stehen.',
            '**Anderes Material** erfasst etwas, das der Katalog nicht kennt – Bezeichnung und Menge genügen.',
            'Steht auf Karte oder Plan ein Symbol für ein Material (Lüfter, Ölbinder), das noch nicht erfasst ist, sagt es eine **Leiste über der Liste**: «Gesetzt, aber nicht erfasst». **Übernehmen** erfasst alles Fehlende mit der Quelle aus dem Bestand – einmal tippen, statt dieselbe Sache zweimal zu erfassen. Gibt es mehr als eine Möglichkeit, heisst der Knopf **Erfassen …** und fragt nach.',
            'Eine Menge auf **0** zu setzen entfernt die Zeile nicht aus dem Protokoll – der Rapport zeigt, was eingesetzt und was zurückgenommen wurde.',
          ] },
        ],
      },
      {
        id: 'zeitplan', title: 'Zeitplan & Schichten', icon: 'clock',
        blocks: [
          { kind: 'lead', text: 'Die zweite und dritte Ansicht der Anwesenheit: nicht «wer ist da», sondern **wer ist wann verfügbar** – für einen Einsatz, der länger dauert als eine Schicht.' },
          { kind: 'list', items: [
            'Im **Zeitplan** liegt jede Person auf einer Zeile; ziehen (oder der Stift) plant ein Verfügbarkeitsfenster. Das ist ein **Plan**, kein Protokoll: er schreibt keine Anwesenheit – die entsteht erst, wenn jemand wirklich antippt.',
            '**Verfügbar** (blass gefüllt) oder **eingeteilt** (Umriss) – der Unterschied zwischen «könnte» und «ist fest eingeplant». Wer tatsächlich da war, steht **grün gefüllt** darunter; das kommt aus der Anwesenheit.',
            'Der **Zeitraum** oben bestimmt, wie viele Stunden auf einmal zu sehen sind.',
            'In **Schichten** werden dieselben Fenster zu benannten Bändern gruppiert («Nacht 22–06»): ein Band anzulegen schreibt keine Schicht, und eine gelöschte Zeile löscht keine Verfügbarkeit.',
            'Beide Ansichten drucken: **Aufs Papier** (der Drucker in der Kopfzeile) – **Verfügbarkeiten**, und sobald es Bänder gibt **Schichtplan**; als PDF oder direkt auf den Stationsdrucker.',
          ] },
        ],
      },
      {
        id: 'checkliste', title: 'Checkliste', icon: 'check',
        blocks: [
          { kind: 'lead', text: 'Eine Liste mit einer Suche: abarbeitbare Aufgaben, Nachschlagen zu Taktik und Stichworten, die Geräte-Anleitungen der Wehr.' },
          { kind: 'list', items: [
            '**Passend** steht zuoberst: die Einträge zu dem, was im Stichwort des Einsatzes steht.',
            '**Aufgaben** – Einsatz-Checklisten (z. B. FU, Lagerapport) mit Fortschrittsanzeige; Punkte abhaken, Verzweigungen folgen mehrstufigen Abläufen.',
            'Die Nachschlage-Gruppen der Wehr – Stichwort suchen und den Eintrag öffnen (mit Gefahren-Farbcode und Skizzen) – und **Anleitungen** für die Geräte.',
          ] },
          { kind: 'lead', text: 'Der Stand bleibt erhalten und wird auf alle Geräte synchronisiert.' },
        ],
      },
      {
        id: 'verlauf', title: 'Verlauf & Eintrag', icon: 'verlauf',
        blocks: [
          { kind: 'lead', text: 'Ein gemeinsames, fortlaufendes Protokoll über Karte und Plan – der Verlauf des Einsatzes.' },
          { kind: 'list', items: [
            '**Eintrag**: kurz tippen öffnet die Texteingabe. **Gedrückt halten** öffnet zwei Felder – **Sprachnotiz** und **Foto** –, die stehen bleiben, bis eines angetippt ist; der Knopf selbst wird dabei zum **✕** und bricht ab. Im Eintrag selbst hängen Aufnehmen, Datei und Foto etwas an; wird der Platz knapp (meist mit offener Tastatur), stehen sie gesammelt unter der **Büroklammer**.',
            'Ab **zwei Buchstaben** werden Namen vorgeschlagen – Personal, Material, Partnerorganisationen, Fahrzeuge und Alarmgruppen, dazu die Posten **EL** und **Stv. EL**. Angetippt wird der ganze Name eingesetzt; im Verlauf und auf dem gedruckten Rapport ist er hervorgehoben. Wer den Posten schreibt, bekommt den Namen dazu («EL (Widmer Céline)»), und wer den Namen schreibt, den Posten. Ein eigenes «Von»-Feld gibt es nicht: der Satz sagt schon, wer gemeldet hat.',
            'Sobald der Satz auf einem Namen endet, stehen **→** und **←** als Vorschlag daneben: ein Tipp schreibt den Pfeil, und «EL → Sanität: Patient stabil» liest sich wie das Funkprotokoll, das der Verlauf ist. Auf dem Papier wird daraus «->».',
            'Solange das Feld **leer** ist, stehen Startchips bereit: zuerst **EL →**, danach die Textbausteine, die auf diesem Einsatz schon geschrieben wurden (sonst die Liste der Wehr). Sie bleiben stehen, bis wirklich getippt wird – ein zweiter Chip hängt sich an den ersten an.',
            'Wesentliche Aktionen (Symbol gesetzt, Zeichnung erstellt/entfernt …) landen automatisch im Verlauf.',
            '**Rückgängig/Wiederherstellen** gilt für Karte, Plan, Trupps – und für die **Anwesenheit**: dort nimmt es den letzten Tipp zurück.',
            'Ein Verlaufseintrag mit Ort springt beim Antippen zurück auf die Stelle in Karte oder Plan; Fotos und Sprachnotizen lassen sich direkt im Verlauf öffnen/abspielen.',
            'Ein **Vertipper** lässt sich korrigieren: der **Stift** in der Zeile steht auf allem, was jemand selber getippt hat – nicht auf dem, was die App über eine Aktion geschrieben hat («Trupp 2 eingerückt»). Die Zeile trägt danach **Korrigiert HH:MM**; der ursprüngliche Wortlaut bleibt im Protokoll und in der Prüfkette.',
            '**Wiedergabe** (▶ beim Verlauf, am Telefon an der Zeitleiste) spielt Karte und Plan zu einem früheren Zeitpunkt ab (Zeitschieber; Bearbeiten ist dabei gesperrt). Im laufenden Einsatz öffnet sie bei «Jetzt», und **Abspielen** beginnt von vorn; im abgeschlossenen öffnet sie am Anfang.',
            'Halb getippter Text im **Eintrag** bleibt stehen, auch wenn die App neu lädt – Fotos und Sprachnotizen nicht.',
          ] },
          { kind: 'sub', text: 'Pendenzen' },
          { kind: 'list', items: [
            'Der **Ring** neben «Info · Auftrag · Sofortmassnahme» macht aus einem Eintrag eine **Pendenz**: sie bleibt offen, bis sie abgehakt ist. Ein Tipp auf den Ring öffnet die Auswahl – **Neue Pendenz**, **Dringende Pendenz**, oder eine bereits offene, an die dieser Eintrag als **Meldung** gehängt wird.',
            'Offene Pendenzen stehen **oben im Verlauf**, dringende zuoberst, danach die ältesten. Die Zeit sagt, **wann sie erteilt wurden**; ein Tipp darauf zeigt stattdessen das Alter. Der Ring links hakt sie ab.',
            'Eine Pendenz sammelt **Meldungen**: die Zeile antippen schreibt eine dazu – mit allem, was ein Eintrag kann, also auch als Sprachnotiz oder Foto. Alle Meldungen stehen unter ihrer Pendenz, und im Verlauf trägt jede den Anfang der Pendenz als Verweis; ein Tipp darauf springt zu ihr.',
            'Eine Pendenz hat von sich aus **keine Fälligkeit** – auf dem Schadenplatz meldet sich niemand zur Uhrzeit zurück. Wer eine will, tippt die **Uhr** neben dem Ring: **in 5/10/15/30/60 Minuten** oder **Uhrzeit …** mit Tag und Zeit – in derselben Zeitauswahl wie überall (Walzen, oder die Zeit eintippen), heute oder an einem der nächsten Tage; ein Zeitpunkt, der schon vorbei ist, lässt sich nicht übernehmen. Eine Erinnerung ist damit keine eigene Sorte Zeile mehr, sondern ein Eintrag, der sich zusätzlich selber meldet – mit Art, Foto und Sprachnotiz wie jeder andere. In der Liste steht die Fälligkeit als Zeit neben der Zeile.',
            'Auf dem Rapport erscheinen sie als **«Aufträge / Pendenzen»** mit Was, Wer, Erteilt und Erledigt; noch offene stehen als **offen** da. Der Abschnitt lässt sich unter **Weitere Druckoptionen** (das **▾** neben dem PDF) abwählen. Auf der **Tafel** steht dieselbe Liste als Seite «Aufträge / Pendenzen» – abgehakt ist auf beiden Seiten abgehakt.',
          ] },
          { kind: 'note', text: '**Wer** wird nicht abgefragt: der Satz nennt ihn. «Werkhof Oberwil stellt Absperrmaterial» genügt – der markierte Name landet als Wer auf dem Rapport.' },
        ],
      },
      {
        id: 'rapport', title: 'Rapport & Abschluss', icon: 'doc',
        blocks: [
          { kind: 'lead', text: 'Der **Einsatzrapport** ist eine eigene Fläche in der Bereichsleiste, nach Material – ein vorausgefülltes Erfassungsblatt, kein Formular von null. Er wird über den ganzen Einsatz hinweg ergänzt, nicht erst am Schluss.' },
          { kind: 'list', items: [
            'Auf breiten Schirmen zwei Spalten: links das **Formular** zum Tippen (Alarmierung, Kurzbericht, Zeiten, Bemerkungen, Rückmeldung ELZ), rechts der **Abgleich** zum Abhaken (Anwesenheit, Material, Partnerorganisationen, Fotos).',
            'Unter dem Titel steht, was erfasst ist – und ein Chip **Kontrolle**, der zählt, was **noch offen** ist («4 offen · 1 Hinweis»): Zeiten, Anwesenheit, Material, Einsatzleiter, Kurzbericht, Rückmeldung ELZ. Ein Tipp öffnet die Liste. Nichts davon blockiert je den Druck.',
            'Der **Kroki-Ausschnitt** liegt als Feld neben dem Formular: verschieben, zoomen, **Hoch/Quer** und der **Kroki-Stand** – welchen Zeitpunkt das Bild zeigt, mit Strichen dort, wo etwas passiert ist. Gedruckt wird genau das, was auf dem Schirm steht; es gibt keinen Bestätigungsschritt.',
            '**Einsatzrapport (PDF)** erzeugt den fertigen Rapport – serverseitig gerendert, ein Knopf. Das **▾** daneben, **Weitere Druckoptionen**, wählt die Abschnitte – was aufs Papier kommt (Kroki, Pläne, Gebäude, Atemschutz, Anwesenheit, Material, Einsatzjournal, Aufträge / Pendenzen, Fotos …) – und lädt die Beilagen als ZIP. Das Menü bleibt beim Anhaken offen.',
            'Wo eine Wehr einen **Stationsdrucker** betreibt: **Drucken** reiht den Rapport dort ein. Eingereiht ist nicht gedruckt – solange der Auftrag hängt, steht **Druckauftrag offen** unter dem Rapportkopf, mit **Prüfen** und **Abbrechen**. Erst wenn der Drucker «gedruckt» meldet, gilt der Rapport als erstellt.',
            'Hat die Wehr eigene Formulare hinterlegt (Verwaltung › Rapport), steht am Ende, unter dem Kroki-Ausschnitt, **Formulare & Links** – eine Liste zum Abhaken. **Öffnen** ruft das Formular auf, mit Stichwort, Ort, Datum und Einsatzleiter bereits ausgefüllt, soweit der Link das vorsieht. Der Haken wird von Hand gesetzt: ob ein Formular abgeschickt wurde, sieht die App nicht.',
            'Stimmt etwas mit dem Datensatz nicht – eine unterbrochene Prüfkette, eine Sprachnotiz ohne Transkript, ein Foto noch in der Warteschlange –, zählt die **Kontrolle** das als **Hinweis** mit; ist alles in Ordnung, erscheint der Chip gar nicht.',
            'Kontaktperson, Verursacher und Rückmeldung ELZ haben am Ende der Zeile ein **Entfällt** – für den Fehlalarm oder die Ölspur, wo es sie nicht gibt. Das ist eine Antwort, keine Übergehung: sie wird festgehalten und steht so im Rapport.',
            '**Einsatz abschliessen** schliesst den Einsatz ab und hält das Einsatzende fest – im Rapportkopf, sobald ein PDF oder ein Druck da ist, sonst im Menü (dann nennt der Dialog den fehlenden Rapport als offenen Punkt). Danach ist der Rapport nur noch zu lesen und zu unterschreiben. Fotos und Sprachnotizen, die noch nicht synchronisiert sind, werden vorher synchronisiert; geht das nicht (offline), **bleiben sie auf diesem Gerät gespeichert** und werden beim nächsten Öffnen synchronisiert – die Bestätigung sagt, wie viele.',
            '**Unterschriften** (freiwillig): Einsatzleiter und Kommandant unterschreiben mit dem Finger – im laufenden wie im abgeschlossenen Einsatz. Ändert sich danach etwas am unterschriebenen Teil, steht die Unterschrift als **ungültig** da; ein Tipp unterschreibt neu.',
            '**Teilen** (unten im Rapport, und im Menü unter **Einsatz teilen**): ein Link auf genau diesen Einsatz, nur zum Lesen – mehr unter «Teilen & Präsentieren».',
          ] },
          { kind: 'note', text: 'Ein abgeschlossener Einsatz lässt sich **wieder öffnen** – spätere Ergänzungen erscheinen in Verlauf und Rapport als **Nachträge**, nichts geht verloren.' },
        ],
      },
      {
        id: 'links', title: 'Teilen & Präsentieren', icon: 'link',
        blocks: [
          { kind: 'lead', text: '**Einsatz teilen** (im Menü beim offenen Einsatz, und im Rapport) gibt einen Link als QR-Code und als Adresse. **Link aufheben** macht ihn sofort ungültig.' },
          { kind: 'list', items: [
            '**Einsatz · lesen** – Karte, Pläne, Verlauf, Fotos, Zeiten. Kein Login, nichts lässt sich ändern. Für Zentrale, EL und Nachbarwehr mitten im Einsatz, für Gemeinde und Nachbarwehr danach: er gilt über den Abschluss hinaus.',
            '**Trupps · bedienen** – nur die Trupps dieses Einsatzes, zum Mitführen auf einem eigenen Gerät (bei den Trupps: **Trupps teilen**). Was dort eingetragen wird, steht im Rapport. Gilt bis zum Abschluss.',
            'Mitarbeiten statt nur ansehen? Auf dem anderen Gerät **anmelden** – ein Link macht niemanden zum Bearbeiter. Im Menü eines Link-Geräts steht dafür **Anmelden**.',
          ] },
          { kind: 'sub', text: 'Präsentieren' },
          { kind: 'list', items: [
            '**Präsentieren** – im Menü auf der Karte des offenen Einsatzes, neben **Teilen** – startet sofort: wer den Einsatz oder den Lese-Link offen hat, kann **Folgen** – sein Bildschirm zeigt, was deiner zeigt, auf jeder Fläche.',
            '**Zeigen** macht aus einem Tipp einen Punkt und aus einem Strich eine Linie, die wieder verblassen – für alle sichtbar, nichts wird gespeichert.',
            '**Beenden** hört auf; **Nicht mehr folgen** gibt den eigenen Bildschirm wieder frei. Läuft schon eine Präsentation, lässt sie sich **übernehmen**. Präsentieren braucht Netz.',
          ] },
        ],
      },
      {
        id: 'erfassung', title: 'Erfassung per QR', icon: 'cam',
        blocks: [
          { kind: 'lead', text: 'Wo eine Wehr die Erfassung aktiviert hat (Verwaltung › «Links & Zugänge»), öffnet ein **QR-Poster** im Magazin die Erfassungs-Ansicht – ohne Login, für alle ohne Tablet-Zugriff.' },
          { kind: 'list', items: [
            'Gewählt wird ein laufender Einsatz oder einer, dessen Rapport noch offen ist; am eigenen Handy lassen sich **Anwesenheit**, **Material**, Zeiten, Angaben, Partnerorganisationen und Fotos erfassen.',
            'Ein Name wird durch Antippen weitergeschaltet: **nicht anwesend → Magazin → Vor Ort → gegangen**. Das **ⓘ** neben der Suche sagt es nochmals, samt der Bedeutung der Zeit daneben (von = Ankunft, bis = Weggang).',
            'Die Angaben fliessen in **denselben Einsatz** wie am KP-Tablet und werden zusammengeführt (bei Abweichungen mit Hinweis zum Prüfen).',
            'Als Rückfall gibt es das **leere Erfassungsblatt (PDF)** zum Ausdrucken und Nachtragen von Hand.',
          ] },
        ],
      },
      {
        id: 'sync', title: 'Mehrgeräte & Offline', icon: 'check',
        blocks: [
          { kind: 'lead', text: 'Alle Geräte sehen denselben Einsatz live.' },
          { kind: 'list', items: [
            'Änderungen werden automatisch synchronisiert; die Anzeige oben zeigt den Stand.',
            'Gleichzeitige Bearbeitung wird pro Objekt zusammengeführt (jüngste Änderung gewinnt).',
            '**Nur-Lesen**: Betrachter sehen die Karte live, ohne die taktischen Werkzeuge.',
          ] },
          { kind: 'sub', text: 'Offline' },
          { kind: 'list', items: [
            '**Offline-Vorbereitung**: die installierte App holt Karte, Pläne, Symbole und Referenzebenen kurz nach dem Öffnen eines Einsatzes von selbst – ohne Dialog, ohne Toast. Mitgeladen wird **jede** eingerichtete Kartenebene, auch die gerade ausgeblendete: eingeblendet wird sie erfahrungsgemäss erst, wenn das Netz schon weg ist. Der Knopf **Alles für offline laden** holt dasselbe jederzeit von Hand.',
            'Wie viel geladen wird, bestimmt der **Offline-Umkreis** der Station (in der Verwaltung, für alle Geräte gleich).',
            'Was tatsächlich bereit ist, sagt **Einstellungen › Dieses Gerät** im Menü – Zeile für Zeile: Karte, Pläne, Symbole, Gefahrgut, Referenzebenen, Personal, Gerätespeicher. **Wetter** und **Objektsuche** brauchen Netz und stehen dort als «nur mit Netz».',
            'Verlässlich offline ist nur die **installierte App**. In einem Browser-Tab kann der Speicher jederzeit geleert werden, und der Tab müsste beim nächsten Einsatz noch offen sein.',
            'Ohne Netz läuft weiter, was auf dem Gerät liegt: zeichnen und Symbole setzen, Atemschutz, Anwesenheit, Material, Verlauf und Rapport. Fotos und Sprachnotizen bleiben gespeichert und gehen später raus.',
            'Sobald wieder Netz da ist, gehen die Änderungen von selbst hinaus und werden mit den anderen Geräten zusammengeführt – pro Objekt, jüngste Änderung gewinnt. Solange etwas aussteht, sagt es die Anzeige oben.',
          ] },
        ],
      },
      {
        id: 'bedienung', title: 'Bedienung & Tag/Nacht', icon: 'move',
        blocks: [
          { kind: 'sub', text: 'Tippen & Ziehen (Touch/iPad)' },
          { kind: 'list', items: [
            'Ein Finger schiebt die Karte/den Plan; zwei Finger zoomen (Pinch).',
            'Kommt die App aus dem Hintergrund zurück, ist kein Werkzeug mehr in der Hand – eine angefangene Zeichnung fragt wie immer, ob sie bleibt.',
            'Auch mit einem Finger: **doppeltippen** zoomt hinein; **tippen, nochmals drücken und ziehen** zoomt stufenlos – nach unten hinein, nach oben hinaus. Gleich auf Karte und Plan, mit der **Auswahl**. Ein Werkzeug hat Vorrang: wo es tippt (Punkte, Messen, Hinzufügen, Notiz, Kreis …), gehört jedes Tippen ihm; wo es zieht (Freihand, Mehrfach), zoomt Doppeltippen weiter. Zwei Finger zoomen immer. Linie und Fläche aus Punkten schliesst ✓ ab, nie ein Doppeltippen.',
            'Nochmals auf **Auswahl** tippen schaltet den Knopf auf **Mehrfach**: ein gezogener Rahmen wählt mehrere Objekte. Ein Objekt zuerst antippen, dann ziehen – ein Finger auf einem nicht gewählten Objekt schiebt die Karte. Linien, Flächen und Kreise verschiebt **✥**. Ein einzelnes gewähltes Objekt kopiert **Duplizieren** in der Leiste der Auswahl.',
            'Einen Mess-, Linien- oder Flächenpunkt **gedrückt halten**, bis der Ring zu ist, entfernt ihn; das **+** in der Mitte einer Strecke fügt einen ein.',
          ] },
          { kind: 'sub', text: 'Maus', only: 'keyboard' },
          { kind: 'list', only: 'keyboard', items: [
            'Scrollen zoomt; **Rechtsklick** auf einen Mess-, Linien- oder Flächenpunkt entfernt ihn.',
          ] },
          { kind: 'sub', text: 'Tasten', only: 'keyboard' },
          { kind: 'list', only: 'keyboard', items: [
            '[[Esc]] nimmt eine Schicht zurück – Werkzeug, offenes Panel, Auswahl (die ganze Reihenfolge unter **Tastaturkürzel**).',
            '[[Entf]] / [[Backspace]] löscht die Auswahl (nicht beim Tippen in ein Feld).',
          ] },
          { kind: 'sub', text: 'Beschriftete Leisten' },
          { kind: 'list', items: [
            'In den **Einstellungen** ([[⌘]] [[,]]) unter «Beschriftung der Werkzeugleisten»: **An** schreibt unter jedes Zeichen sein Wort – in der linken und der rechten Leiste, in der Leiste des gewählten Werkzeugs (bei der Linie «Freihand» · «Punkte» · «Abbrechen») und in der Ansichtsleiste unten rechts, im Einsatz wie auf «Karte & Objekte». **Aus** lässt überall nur die Zeichen stehen – auch auf den Knöpfen der Leiste oben («Rückgängig», «Wiederherstellen», «Verlauf», «Eintrag») und auf den schwebenden Knöpfen am Kartenrand («Gebäude-Info», «Messungen»). «Verlauf», «Gebäude-Info» und «Messungen» öffnen auf einen Tipp, was sie sind; «Eintrag» gedrückt halten bietet Sprachnotiz und Foto. Für alle, die die Symbole noch nicht auswendig kennen – die Leisten werden dafür etwas breiter, und «Ausklappen» braucht es dann nicht mehr – im Einsatz wie auf «Karte & Objekte». Auf dem **Telefon** steht sie von Anfang an auf **An**.',
            'Ist sie aus, bleibt es beim Zeichen; ein Tipp auf **Ausklappen** zeigt die Namen für so lange, wie die Leiste offen bleibt.',
            'Überall sonst gilt: einen Knopf, auf dem nur ein Zeichen steht, **gedrückt halten** – nach einem kurzen Moment steht sein Wort als Blase darüber, auf Touch mit einem kurzen Summen. Das Loslassen löst den Knopf dabei **nicht** aus: fragen, was etwas ist, darf es nicht gleich auch tun. An der Maus genügt Draufzeigen.',
          ] },
          { kind: 'sub', text: 'Tag / Nacht' },
          { kind: 'list', items: [
            'In den **Einstellungen** ([[⌘]] [[,]]) unter «Farbschema»: Automatisch (folgt dem Tageslicht), Gerät (folgt dem Hell/Dunkel des Tablets oder Telefons), Tag oder Nacht. Der Nachtmodus dämpft Karte und Oberfläche fürs Dunkle.',
          ] },
        ],
      },
      // Die Stationsdaten stehen hier, weil die zwei Regeln der Arbeitsmappe sonst nur in einer
      // Anleitung für Selbst-Betreiber stünden – und wer gleich die Mannschaft überschreibt,
      // liest die nicht. Kurz gehalten: die Verwaltung erklärt sich auf ihren eigenen Seiten,
      // hier steht das, was man vorher wissen muss.
      {
        id: 'verwaltung', title: 'Verwaltung & Stationsdaten', icon: 'gear',
        blocks: [
          { kind: 'lead', text: 'Was für die ganze Wehr gilt – Personal, Dienstgrade, Fahrzeuge, Material, Kartenebenen, Objektpläne, Checklisten – wird unter **Verwaltung** gepflegt, nicht im Einsatz. Der Zugang dorthin ist ein eigener **Adminschlüssel**, nicht die Einsatz-PIN.' },
          { kind: 'sub', text: 'Die Arbeitsmappe (Excel)' },
          { kind: 'list', items: [
            'Unter **Daten › Arbeitsmappe** gibt es die Listen der Wehr als eine einzige Excel-Datei: herunterladen, in Excel, Numbers oder LibreOffice bearbeiten, wieder hochladen. Acht Blätter – Personal, Dienstgrade, Fahrzeuge, Mittel, Mittel-Bestände, Quellen, Partnerorganisationen, Symbolfelder (die Blätter heissen so, wie sie in der Datei stehen).',
            'Vor dem Schreiben kommt immer eine **Vorschau**: Blatt für Blatt, was neu wäre, was sich ändert, was wegfällt – und jede abgelehnte Zeile mit Blatt und Zeilennummer. Bis zur Bestätigung ist nichts geschrieben, und Abbrechen schreibt nichts.',
            'Dieselbe Datei nochmals hochgeladen ändert gar nichts. Der Download ist damit auch die Vorlage – und man kann ihn gefahrlos nur zum Nachschauen holen.',
          ] },
          { kind: 'note', text: '**Ein fehlendes Blatt ist kein leeres Blatt.** Ein Blatt ganz aus der Datei zu löschen lässt diese Liste unverändert. Nur die Zeilen zu löschen und die Titelzeile stehen zu lassen leert sie – genau so leert man eine Liste absichtlich.' },
          { kind: 'note', text: '**«Fehlt» heisst zweierlei.** Eine Person, die im Blatt «Personal» fehlt, wird **deaktiviert** und nie gelöscht – abgeschlossene Einsätze lösen ihren Namen über diese Zeile auf. Eine Kennung, die in einer der anderen Listen fehlt, wird **entfernt**. Die Vorschau benennt beides mit genau diesen Wörtern und zählt es nicht nur.' },
          { kind: 'sub', text: 'Wenn doch etwas schiefgeht' },
          { kind: 'list', items: [
            'Jede Änderung an den **Listen** hebt den Stand von vorher auf: **Sicherung › Letzte Änderungen** zeigt sie mit Zeitpunkt und holt einen davon zurück – egal ob ein Formular, die Arbeitsmappe oder das Terminal geschrieben hat.',
            '**Das Personal steht dort nicht drin.** Personen sind keine Konfiguration, sondern eigene Einträge – ein Import, der nur das Blatt Personal anfasst, taucht unter «Letzte Änderungen» gar nicht auf. Dafür wird dort auch nie jemand gelöscht, nur deaktiviert: rückgängig heisst wieder aktivieren. Wer die Liste als Ganzes zurückholen will, nimmt die Datei, die er vor dem Import heruntergeladen hat.',
            'Die Arbeitsmappe ist **keine Sicherung**: sie deckt nur die Listen ab. Die Sicherung ist der JSON-Export unter **Sicherung**.',
          ] },
        ],
      },
    ] as HelpSection[],
  },
} as const
