// German copy · the capture (QR) app.
// One slice of the canonical `de` catalogue, assembled in ../de.ts — read the rules at the
// top of that file before adding or renaming a key here.

export const captureCopy = {
  // Erfassung view (/e/<token>) — what the poster in the Magazin opens. No login, no map;
  // deliberately NOT the crew's training surface.
  capture: {
    reportNoJournal: 'Verlauf fehlt im Rapport – später nochmals erstellen',
    // Verlauf rows for whatever gets captured via the poster. «(QR)» is on them because a row
    // with no author in the legal record doesn't say who wrote it — on the tablet that is the
    // signed-in person, on the poster nobody.
    logAttendanceLeft: '{name} gegangen (QR)',
    logAttendanceCleared: '{name} aus der Anwesenheit entfernt (QR)',
    logAttendanceRestored: '{name} wiederhergestellt (QR)',
    logTimes: 'Zeiten von {name} korrigiert (QR)',
    // ⚠️ kein «von wem»: der Poster fragt seit 15.08. nicht mehr, wer erfasst – «(QR)» ist die
    // ganze Wahrheit über die Herkunft dieser Zeile.
    logMittel: '{label}: {menge} {unit} (QR)',
    logAttachmentAdd: 'Rapport-Foto hinzugefügt (QR)',
    logAttachmentRemove: 'Rapport-Foto entfernt (QR)',
    logMeta: 'Rapportangaben geändert (QR): {fields}',
    title: 'Einsatz erfassen',
    invalid: 'Dieses Plakat ist nicht mehr gültig',
    invalidHint: 'Das aktuelle Plakat im Magazin scannen. Hängt dort nur dieses? Auf dem Papier-Erfassungsblatt notieren und der Einsatzleitung melden.',
    noIncidents: 'Zurzeit kein erfassbarer Einsatz.',
    // unter der Liste und auf der leeren: warum ein Einsatz hier fehlt, und was dann
    noIncidentsHint: 'Hier erscheinen Einsätze der letzten {days} Tage ohne fertigen Rapport. Fehlt euer Einsatz? Auf dem Papier-Erfassungsblatt notieren oder der Einsatzleitung melden – sie kann ihn später nachtragen.',
    // the Einsatz left the poster while the form was open, or while a text waited on this phone
    goneTitle: 'Dieser Einsatz ist hier nicht mehr erfassbar',
    goneHint: 'Der Rapport ist fertig, der Einsatz ist archiviert, oder er ist älter als {days} Tage. Am KP-Tablet ist er weiterhin vollständig.',
    goneBack: 'Zur Liste',
    lostHead: 'Nicht übernommen – am KP-Tablet nachtragen oder der Einsatzleitung melden:',
    lostPhoto: 'Foto {file}',
    lostDone: 'Erledigt',
    // the empty list re-reads by itself (mock pick kpf-04 C, 13.12.2026)
    listLive: 'Ein neuer Einsatz erscheint von selbst.',
    listCheckedAt: 'Zuletzt geprüft {time} Uhr',
    listCheckNow: 'Jetzt prüfen',
    listChecking: 'Wird geprüft …',
    listCheckFailed: 'Prüfen ging nicht – die Liste versucht es weiter von selbst.',
    searchName: 'Name suchen …',
    // Schnellfilter neben der Suche: alle, die schon abgehakt sind – gekommen wie gegangen
    filterRecorded: 'Erfasste',
    back: 'Zurück',
    alarmedAt: 'Alarm {t}',
    saveFailed: 'Nicht alles gespeichert – erneut versuchen',
    saveFailedOffline: 'Server nicht erreichbar – nicht alles ist gespeichert.',
    retry: 'Erneut versuchen',
    mittelRemoved: '{label} entfernt',
    mittelExtra: 'Weitere erfasste Positionen',
    gerettete: 'Gerettete',
    gerettetePersonen: 'Personen',
    geretteteTiere: 'Tiere',
    rueckmeldung: 'Rückmeldung ELZ',
    rueckName: 'Name wählen …',
    rueckZeit: 'Zeit',
    jetzt: 'Jetzt',
    kurzberichtHead: 'Kurzbericht',
    // Rapport photos on the Erfassung poster: pictures belonging to the Rapport (ID, damage)
    partnersHead: 'Partnerorganisationen',
    partnerOrg: 'Organisation',
    partnerNote: 'Bemerkung',
    partnerAdd: 'Organisation hinzufügen',
    // the field's placeholder — the verb is the «+» beside it (27.09.2026, slim sweep · mockup 5:
    // «hinzufügen» rows lose the word; partnerAdd stays the name of the button and the field)
    partnerPlaceholder: 'Organisation …',
    partnerRemove: 'Organisation entfernen',
    beilagenHead: 'Fotos',
    beilagenAdd: 'Foto hinzufügen',
    beilagenBusy: 'Wird synchronisiert …',
    beilagenCaption: 'Bildlegende',
    beilagenRemove: 'Foto löschen',
    beilagenFailed: 'Foto konnte nicht synchronisiert werden.',
    photoWaiting: 'Noch nicht synchronisiert',
    photoUnkept: 'Nicht auf dem Gerät gespeichert – Seite offen lassen',
    kurzberichtPlaceholder: 'Was ist passiert, was wurde gemacht?',
    gruppenHead: 'Alarmierung Gruppen',
    fahrzeugeHead: 'Ausrückzeiten der Fahrzeuge',
    einsatzleiter: 'Einsatzleiter',
    rapportPdf: 'Rapport-PDF',
    pdfFailed: 'PDF nicht erstellt – erneut versuchen',
    sectionZeiten: 'Alarmierung und Ausrücken',
    sectionAngaben: 'Einsatzangaben',
    abschlussHead: 'Abschluss',
    // Was vor dem Ausdrucken noch fehlt – dieselben Mindestangaben wie auf dem KP-Tablet
    // (lib/abschluss). Jeder Punkt ist ein Chip, der seinen Abschnitt öffnet und das Feld zeigt.
    missingHead: '{n} offen',
    missingGo: '{step} öffnen',
    missingNote: 'Offene Felder bleiben auf dem Ausdruck leer.',
    missingCount: (n: number) => (n === 1 ? '1 Angabe fehlt noch.' : `${n} Angaben fehlen noch.`),
    // was eine Seite in der Navigation über sich sagt, solange ihr nichts fehlt («{n} offen» sonst)
    stateNothing: 'nichts erfasst',
    stateRecorded: '{n} erfasst',
    stateComplete: 'vollständig',
    // am Feld selbst, und am Titel eines Teils, der leer bleiben darf
    open: 'offen',
    optional: 'falls nötig',
    ausgerueckt: 'Ausgerückt',
    kontaktperson: 'Kontaktperson',
    kontaktpersonPlaceholder: 'Eigentümer / Melder',
    kontaktpersonTelefon: 'Telefon Kontaktperson',
    kontaktpersonTelefonPlaceholder: 'Telefonnummer',
    kontaktpersonCall: 'Kontaktperson anrufen',
    von: 'von',
    bis: 'bis',
    personTime: '{edge}, {name}',
    ende: 'Einsatzende',
    sectionPersonen: 'Anwesenheit',
    presentCount: '{n} anwesend',
    stateLeft: 'Gegangen',
    startHint: 'Ort wählen. Beginn um {t} Uhr (Alarmzeit).',
    autoSave: 'Speichert automatisch',
    saving: 'Wird gespeichert …',
    inStation: 'Im Magazin',
    removeAttendance: 'Entfernen',
    removePerson: '{name} aus der Anwesenheit entfernen?',
    removeConsequence: 'Alle Zeiten und Bemerkungen dieser Person werden entfernt.',
    attendanceChanged: 'Anwesenheit inzwischen geändert. Bitte den neuen Stand prüfen.',
    entryChanged: 'Inzwischen anders erfasst – nicht übernommen: {entry}',
    emptyRoster: 'Für einen Gast den Namen ins Suchfeld eingeben.',
    returnEarliest: 'Rückkehr frühestens am {t}. Die bisherige Zeit bleibt.',
    arrivalFirst: 'Zuerst «von» prüfen. Die Ankunft fehlt oder liegt in der Zukunft.',
    departureFirst: 'Zuerst «bis» prüfen. Der Weggang fehlt oder liegt in der Zukunft.',
    outputTitle: 'Rapport ausgeben',
    navLabel: 'Erfassen',
    sectionMaterial: 'Material',
    cancel: 'Abbrechen',
    mittelCount: (n: number) => (n === 1 ? '1 Position' : `${n} Positionen`),
    pickMaterial: 'Material wählen …',
    add: 'Hinzufügen',
    notePlaceholder: 'Notiz für den Verlauf …',
    loadFailedOffline: 'Server nicht erreichbar',
    clockSkew: 'Die Uhr dieses Geräts weicht um {n} Minuten ab – erfasste Zeiten prüfen.',
    searchMaterial: 'Material suchen …',
    // Cross-visibility QR ↔ KP: the live-dot line in the capture header once the KP tablet
    // has the incident (editor_opened_at latch), and the quiet hint that de-emphasizes the
    // print buttons — the full rapport (incl. Kroki) will come from the KP.
    kpActive: 'KP-Tablet aktiv',
    kpActiveHint: 'Das KP-Tablet ist im Einsatz – der vollständige Rapport (mit Kroki) kommt von dort.',
    // dasselbe, aber ohne laufendes KP-Tablet: der Normalfall, nicht eine Meldung über jetzt
    kpNormallyHint: 'Der vollständige Rapport (mit Kroki) kommt normalerweise vom KP-Tablet.',
    // tablet-side mirror: chip on the QR-writable surfaces (Anwesenheit, Mittel, Rapport)
    usageChip: 'QR: {n} Einträge · zuletzt {t}',
    usageChipOne: 'QR: 1 Eintrag · zuletzt {t}',
    // Übung: the poster reaches Übungen just like real Einsätze — whoever captures has to tell
    // the two apart at a glance (list, header, and before every print).
    exerciseHint: 'Übung – zählt nicht für die Einsatzstatistik.',
    // The list mixes the fresh Einsatz with the backlog that hasn't been reported yet; without a
    // split, a three-week-old Einsatz sits directly below tonight's.
    groupCurrent: 'Aktuell',
    groupBacklog: 'Noch offen',
    beilageRemoved: 'Beilage entfernt',
    // one structured Rapportangaben statement, in the tablet's words (lib/report ·
    // changedReportMetaLines), marked like every other poster row
    logMetaStatement: '{statement} (QR)',
  },
  // admin/capturePdf · downloadSheetPdf: the Erfassungsblatt (the Rapport and /admin)
  capturePdf: {
    sheetHead: 'Erfassungsblatt Einsatz',
    sheetIncident: 'Einsatz',
    sheetAdresse: 'Adresse / Objekt',
    sheetEigentuemer: 'Eigentümer / Verursacher',
    sheetGerettete: 'Gerettet',
    sheetZeiten: 'Alarmierungs- / Ausrückzeiten',
    sheetPartner: 'Partnerorganisationen',
    sheetPartnerOther: 'Weitere',
    sheetRueckmeldung: 'Rückmeldung ELZ',
    sheetZeit: 'Zeit',
    sheetDate: 'Datum',
    sheetAlarm: 'Alarmiert',
    sheetEnde: 'Einsatzende',
    sheetKontakt: 'Kontaktperson',
    sheetKontaktTelefon: 'Telefon',
    // ⚠️ The section names are the Einsatzrapport's (backend · app/report · L) – the sheet is
    // its paper twin, and whoever transfers a filled-in sheet into the app reads both side by
    // side. Instructions like «(abhaken, ggf. von–bis)» only existed here and turned the same
    // rubric into two differently named ones.
    sheetSignatures: 'Unterschriften',
    sheetOrtDatum: 'Ort, Datum',
    sheetName: 'Name',
    sheetEl: 'Einsatzleiter',
    sheetKdt: 'Kommandant',
    sheetPersonen: 'Personal / Anwesenheit',
    sheetMaterial: 'Material',
    sheetNotizen: 'Kurzbericht / durchgeführte Arbeiten',
  },
} as const
