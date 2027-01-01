// German copy · incident switcher, archive, history, Abschluss, data sources, replay.
// One slice of the canonical `de` catalogue, assembled in ../de.ts — read the rules at the
// top of that file before adding or renaming a key here.

export const incidentCopy = {
  // TopBar incident switcher dropdown
  incidentSwitcher: {
    noIncident: 'Kein Einsatz',
    savedAt: 'Synchronisiert um {t}',
    // the card's clock pill (27.09.2026, slim sweep · mockup 10): the glyph is the label, the
    // full sentence is its title (startedFull)
    startedRow: '{t} · {d}',
    startedFull: 'Zeit Alarmierung {t} · {d}',
    saved: 'Synchronisiert',
    badgePending: 'Wird gespeichert und synchronisiert',
    badgeOffline: 'Offline – auf diesem Gerät gespeichert',
    badgeError: 'Nicht synchronisiert – auf diesem Gerät gespeichert',
    // Storage full: the other states promise «auf diesem Gerät gespeichert» – and that is exactly what does
    // NOT hold here, the changes only live for this app session.
    badgeStorage: 'Speicher voll – Änderungen sind NICHT auf diesem Gerät gespeichert und gehen beim Schliessen der App verloren',
    offlineShort: 'Offline',
    errorShort: 'Nicht synchronisiert',
    storageShort: 'Speicher voll',
    staleShort: 'Server antwortet nicht',
    // …and its Meldeleiste row (S1, 20.10.2026): the state that loses work says so where messages stand
    storageMeldung: 'Speicher voll – Änderungen nicht auf diesem Gerät gespeichert',
    storageMeldungSub: 'App offen lassen und Einträge herunterladen – beim Schliessen gehen sie sonst verloren.',
    // one-shot warning toasts (useIncidentSync) — once per episode
    syncErrorToast: 'Nicht synchronisiert – Änderungen sind auf diesem Gerät gespeichert.',
    syncOfflineToast: 'Immer noch offline – Änderungen sind auf diesem Gerät gespeichert.',
    // clock skew (useIncidentSync · X-Server-Time): device-local timestamps feed the legal
    // record, so a clock minutes off is said once per episode — same wording as the capture
    // surface's skew line (capture.clockSkew)
    clockSkewToast: 'Die Uhr dieses Geräts weicht um {n} Minuten ab – erfasste Zeiten prüfen.',
    // Boot: the incident list came out of the offline cache
    bootOffline: 'Offline – gespeicherte Daten werden angezeigt.',
    // …with the time of the stored copy on screen (lib/bootWait · offlineLine): «14:05», «26.11. 23:50» on another day
    bootOfflineAt: 'Offline – gespeicherte Daten von {time} werden angezeigt.',
    // …and how old the station's data and the login are (lib/offlineFacts, Astra hunt kp-front-15)
    bootOfflineStation: 'Stationsdaten vom {time}.',
    bootOfflineRelogin: 'Für den Abgleich voraussichtlich neu anmelden.',
    // Boot: the server REFUSED the list (not silence — that takes the cached list above); the
    // launcher then shows no Einsätze and this says why
    bootListFailed: 'Einsatzliste nicht geladen',
    // A human's open (launch card / switcher / banner / Verlauf) failed and the server gave no
    // usable reason of its own (App · openIncident)
    openFailed: 'Einsatz nicht geöffnet – nichts verloren, erneut antippen',
    // …because the server could not be asked and no workspace is cached on this device
    openFailedNoCache: 'Dieser Einsatz ist auf diesem Gerät nicht gespeichert – braucht Netz',
    syncNow: 'Jetzt synchronisieren',
    // The button used to run silently: on an already-synced Einsatz — the normal case — a tap
    // looked exactly like no tap at all. Now the icon spins while it runs and a message says
    // what came of it.
    syncDone: 'Alles synchronisiert',
    // group titles in the menu: this Einsatz first (its card), then WHICH Einsatz, then the app.
    incidents: 'Einsätze',
    app: 'App',
    // …und die Tür zu allem, was vorbei ist: im Menü stehen nur laufende Einsätze.
    allIncidents: 'Alle Einsätze',
    report: 'Einsatzrapport',
    // Correct Adresse, Kategorie, Stichwort — the same form as when opening. Also sits in the
    // Rapport («Aus den Einsatzdaten › Bearbeiten»); in the menu, because a wrong location gets
    // noticed long before anybody opens the Rapport.
    editMeta: 'Einsatzdaten bearbeiten',
    archive: 'Einsatz abschliessen',
    // Kurzformen für die Aktionen IN der Karte des aktiven Einsatzes: die Karte nennt den
    // Einsatz schon in der Titelzeile, das Wort davor wäre dreimal dasselbe. Die vollen
    // Beschriftungen bleiben als title/aria-label an den Knöpfen.
    editMetaShort: 'Ändern',
    archiveShort: 'Abschliessen',
    // der Zähler schon im Menü, damit die Prüfung sichtbar ist, bevor jemand drückt
    archiveOpen: 'Rapport: {n} offen',
    // «Teilen» in der Karte des aktiven Einsatzes — die zweite Tür zum Einsatz-Link, der bis
    // 01.09. nur im Rapport stand. Mitten im Einsatz will ihn jemand einer Nachbarwehr
    // hinhalten und nicht dafür die Abschluss-Fläche öffnen. Gleiche Fläche wie dort.
    share: 'Einsatz teilen',
    shareShort: 'Teilen',
    noOpenIncidents: 'Keine offenen Einsätze',
    logout: 'Abmelden',
    // «Abmelden» ALWAYS asks (23.09.2026, lib/logoutConfirm): afterwards this device opens no
    // Einsatz without a PIN. Offline and/or with something unsent, the SAME card adds what it
    // costs on top — one ask, not a second dialog model for the expensive case.
    logoutTitle: 'Abmelden?',
    logoutMsg: 'Danach öffnet dieses Gerät Einsätze erst wieder nach einer Anmeldung mit PIN.',
    logoutAlarm: 'Dieses Gerät klingelt dann auch nicht mehr, wenn ein Trupp überfällig ist.',
    logoutOffline: 'Eine neue Anmeldung ist erst wieder mit Netz möglich – bis dahin öffnet dieses Gerät keinen Einsatz.',
    logoutUnsyncedOne: '1 Eintrag ist noch nicht synchronisiert. Er bleibt auf diesem Gerät und wird synchronisiert, sobald du dich wieder anmeldest.',
    logoutUnsyncedMany: '{n} Einträge sind noch nicht synchronisiert. Sie bleiben auf diesem Gerät und werden synchronisiert, sobald du dich wieder anmeldest.',
    // …where only the Einsatz itself (Karte, Pläne, lists) is still unsent, no countable entry
    logoutUnsyncedChanges: 'Änderungen sind noch nicht synchronisiert. Sie bleiben auf diesem Gerät und werden synchronisiert, sobald du dich wieder anmeldest.',
    // die Mitteilung des Telefons, wenn die App mit Ungesendetem verlassen wird (lib/native/useUnsentNotice)
    unsentOne: '1 Eintrag ist noch nicht gesendet',
    unsentMany: '{n} Einträge sind noch nicht gesendet',
    unsentChanges: 'Änderungen sind noch nicht gesendet',
    unsentText: 'Öffne KP Front mit Netz, dann geht alles raus.',
    appVersion: 'App-Version (Build)',
    // «Nur ansehen» in the pill's status slot (M6 A, 13.11.2026), the reason in the opened card
    viewOnly: 'Nur ansehen',
    viewOnlyWhy: { viewer: 'Betrachter', el: 'Einsatzleitung', link: 'Einsatz-Link' },
    // the shut pill's dot, red: another Einsatz has a Trupp at the alarm tier
    foreignAlarmDot: 'Atemschutz-Alarm in einem anderen Einsatz',
    // C8 (17.11.2026): a view-link guest whose browser holds no login – the identity row says
    // «Einsatz-Link · Betrachter» and offers the way to the bare site’s sign-in
    login: 'Anmelden',
    // …or, in grey, simply another REAL Einsatz running – an Übung alone never draws it
    otherEinsatzDot: 'Weiterer Einsatz läuft',
    // the menu card while reads keep failing on a device with a network (lib/staleRead): «01:12», «26.11. 23:50» on another day
    lageStale: 'Lage vom {time} – Server antwortet nicht',
    // …and its short form in the top bar, under the Einsatz's name
    lageShort: 'Lage vom {time}',
  },
  // Persistentes Band, solange ein abgeschlossener Einsatz nur-lesend offen ist (ArchivedBanner).
  // ⚠️ EIN WORTPAAR für den ganzen Lebenslauf: abschliessen / wieder öffnen. «Archiviert» und
  // «reaktivieren» waren zwei weitere Wörter für dieselbe Sache – drei Vokabeln für einen
  // Zustandswechsel, den man im Einsatz nicht nachschlagen geht. «Archiv» bleibt frei für das,
  // was es beschreibt: die Liste.
  archived: {
    title: 'Einsatz abgeschlossen',
    // wer nichts wieder öffnen kann (Betrachter, Link-Sitzungen)
    hintViewOnly: 'Nur ansehen.',
    back: 'Zurück',
    reactivate: 'Wieder öffnen',
    // offline (05.10.2026): «Wieder öffnen» is the server's call (it writes the reopen boundary
    // the Atemschutz clocks restart from), so it is said up front, not discovered by a failure
    reactivateOffline: 'Braucht Netz',
    // the Einsatz card's closed pill: the CURRENT close time
    closedAt: 'Abgeschlossen {t}',
    // …and «Wieder öffnen» while it runs (#6): the reopen is three server round trips
    reopening: 'Wird geöffnet …',
    reactivateNeedsServer: 'Wieder öffnen nicht bestätigt – Netz und Einsatzstatus prüfen.',
    // N3 (25.09.2026): das Einsatz wurde auf einem ANDEREN Gerät abgeschlossen, während es hier
    // offen war — die Meldeleiste sagt, warum der Bildschirm eben nur-lesend geworden ist.
    closedElsewhere: 'Einsatz wurde auf einem anderen Gerät abgeschlossen ({t} Uhr)',
    closedElsewhereSub: 'Zum Bearbeiten wieder öffnen.',
    // …und was dieses Gerät danach noch schicken wollte (ein Kontakt, eine Tafel-Änderung von
    // offline): nicht übernommen, aber nicht verloren.
    closedRefusedOne: '1 Eintrag dieses Geräts kam nach dem Abschluss und wurde nicht mehr übernommen. Er bleibt auf diesem Gerät gespeichert.',
    closedRefused: '{n} Einträge dieses Geräts kamen nach dem Abschluss und wurden nicht mehr übernommen. Sie bleiben auf diesem Gerät gespeichert.',
    closedExport: 'Einträge herunterladen',
    closedDismiss: 'Ausblenden',
    // …und der Weg zurück: auf einem anderen Gerät «Wieder öffnen» — der Bildschirm ist wieder live
    reopenedElsewhere: 'Einsatz wurde auf einem anderen Gerät wieder geöffnet ({t} Uhr)',
    // …und der Rapport eines abgeschlossenen Einsatzes sagt es, mit «Wieder öffnen» daneben
    rapportClosedHint: 'Einsatz abgeschlossen – zum Bearbeiten wieder öffnen.',
    rapportClosedViewOnly: 'Einsatz abgeschlossen – nur ansehen.',
    // …und die Atemschutz-Link-Tafel, deren Halter nichts wieder öffnen kann
    linkClosedTitle: 'Einsatz abgeschlossen – nur noch ansehen',
    // D1: der Link wurde für seinen eigenen Einsatz abgelehnt (widerrufen) – nichts mehr annehmen
    linkRefusedTitle: 'Dieser Link gilt nicht mehr – nur noch ansehen',
    reopenedElsewhereSub: 'Wieder bearbeitbar – spätere Einträge erscheinen als Nachträge.',
    // was beim Abschluss zurückgestellt wurde, geht jetzt raus – als Nachtrag
    reopenedParkedOne: 'Wieder bearbeitbar. 1 Eintrag dieses Geräts, der nach dem Abschluss nicht übernommen wurde, wird jetzt synchronisiert – als Nachtrag.',
    reopenedParked: 'Wieder bearbeitbar. {n} Einträge dieses Geräts, die nach dem Abschluss nicht übernommen wurden, werden jetzt synchronisiert – als Nachträge.',
    // the top bar's word beside the lock
    closedShort: 'Abgeschlossen',
  },
  // «Vor dem Senden prüfen» (21.12.2026). A match can be 150 m away or predate the outage.
  // Keep the whole device phrase in {here} so each locale can choose its article.
  duplicateReview: {
    kicker: 'Synchronisierung',
    title: 'Ist das derselbe Einsatz?',
    // the lede names what the server holds: an alarm, another device's Einsatz, or several
    ledeAlarm: 'Ort und Zeit passen zu einer Alarmmeldung.',
    ledeOther: 'Ort und Zeit passen zu einem laufenden Einsatz.',
    ledeNone: 'Kein laufender Einsatz passt mehr.',
    ledeMany: 'Ort und Zeit passen zu {n} laufenden Einsätzen.',
    hereTablet: 'auf diesem Tablet',
    herePhone: 'auf diesem Gerät',
    localTag: 'Nur {here}',
    serverTag: 'Server',
    serverTagDivera: 'Divera · Server',
    entriesOne: '1 Eintrag im Verlauf',
    entriesMany: '{n} Einträge im Verlauf',
    // the server card's last line: the alarm's number, then «Alarmmeldung» (copy.intake.alarmMessage)
    serverNumber: 'Einsatz {n}',
    notice: 'Du kannst weiterarbeiten. Bis zur Klärung bleiben deine Einträge {here}.',
    // …after a consent the server did not take: a match the comparison did not show yet
    noticeNewMatch: 'Ein weiterer Einsatz ist dazugekommen – bitte nochmals prüfen.',
    review: 'Zuordnung prüfen',
    attach: 'Original als Beilage sichern',
    attachNotice: '«{title}» erhält eine schreibgeschützte Beilage mit Verlauf, Karte und Fotos. Trupps und Zeiten bleiben unverändert.',
    attachBusy: 'Beilage wird gesichert …',
    attachDone: 'Beilage im Verlauf gesichert',
    attachFailed: 'Beilage nicht gesichert – Zuordnung erneut prüfen',
    attachLocked: 'Einsatz im anderen Tab schliessen und erneut versuchen',
    attachStorage: 'Daten nicht vollständig lesbar – Original bleibt {here}',
    retry: 'Beilage erneut senden',
    retryNotice: 'Bestätigung für «{title}» fehlt. Erneutes Senden erzeugt keine zweite Beilage.',
    separate: 'Als eigenen Einsatz synchronisieren',
    separateBusy: 'Wird synchronisiert …',
    later: 'Später klären',
    // the consent's outcomes (lib/actFailed splits the failure on « – »)
    separateDone: 'Eigener Einsatz – Einträge werden synchronisiert',
    separateFailed: 'Nicht synchronisiert – Einträge bleiben {here}',
    // the Meldeleiste row that stands until the decision, and the Einsatz pill's status
    rowSub: '«{title}» bleibt {here}, bis die Zuordnung geklärt ist.',
    rowAction: 'Klären',
    status: 'Zuordnung offen',
  },
  // Einsätze history list
  history: {
    title: 'Einsätze',
    empty: 'Noch keine Einsätze.',
    emptySub: 'Eröffnete und abgeschlossene Einsätze erscheinen hier.',
    // a viewer's window (docs/roles-and-access.md · «The viewer's window»): the list's foot
    // line, and its empty state – «Noch keine Einsätze» was false after a quiet week
    windowNote: 'Hier stehen die laufenden Einsätze und die der letzten {n} Tage.',
    windowNoteOne: 'Hier stehen die laufenden Einsätze und die des letzten Tages.',
    windowNoteRunning: 'Hier stehen nur die laufenden Einsätze.',
    emptyWindow: 'Keine Einsätze.',
    noLocation: 'ohne Ort',
    // a KP Rück hand-over's own number, bold before the place (mock pick kpf-05 A, 13.12.2026)
    kpRueckNumber: 'KP Rück · Einsatz {n}',
    // …a number that names itself («Einsatz 14», «E-142») gets no second «Einsatz»
    kpRueckRef: 'KP Rück · {n}',
    // the no-hit line names what it searched (mock pick kpf-06 B): the list is the whole history
    noHitsAll: 'Keine Treffer für «{q}» – gesucht in allen {n} Einsätzen.',
    noHitsAllOne: 'Keine Treffer für «{q}» – gesucht in 1 Einsatz.',
    noHitsIn: 'Keine Treffer für «{q}» – gesucht in {n} Einsätzen.',
    searchPlaceholder: 'Einsatz suchen …',
    groupOpen: 'Offen',
    groupToday: 'Heute',
    groupWeek: 'Letzte 7 Tage',
    offlineNote: 'Offline: Ansehen geht, Abschliessen und Wieder öffnen brauchen Netz.',
    // a running Einsatz's span in its row: «seit 14:00» (no end yet)
    since: 'seit {t}',
    reactivate: 'Wieder öffnen',
    reactivateConfirmTitle: 'Einsatz wieder öffnen',
    reactivateConfirmMsg: 'Der Einsatz wird wieder geöffnet und ist bearbeitbar. Spätere Änderungen erscheinen im Verlauf und Rapport als Nachträge.',
    reactivateConfirmBtn: 'Wieder öffnen',
    statusArchived: 'Abgeschlossen',
    archiveConfirmTitle: 'Einsatz abschliessen',
    archiveConfirmMsg: 'Der Einsatz wird abgeschlossen und das Einsatzende festgehalten. Danach nur noch lesen und unterschreiben – für Korrekturen wieder öffnen.',
    archiveConfirmBtn: 'Abschliessen',
    // hard delete — Übungen only (the backend rejects everything else); deliberately NOT
    // undoable, hence the danger confirm instead of confirm-with-undo
    deleteExercise: 'Löschen',
    deleteConfirmTitle: 'Übung löschen',
    deleteConfirmMsg: 'Die Übung wird mit allen Daten (Verlauf, Fotos, Rapport) endgültig gelöscht. Das kann nicht rückgängig gemacht werden.',
    deleteConfirmBtn: 'Endgültig löschen',
    // quick filters over the list (27.10.2026): Ernstfall | Übung, one Einsatzart, Rapport offen
    filterAria: 'Einsätze filtern',
    filterKindHead: 'Ernstfall / Übung',
    filterAll: 'Alle',
    filterReal: 'Ernstfall',
    filterExercise: 'Übung',
    filterType: 'Einsatzart',
    filterRapportOpen: 'Rapport offen',
    deleteFailed: 'Nicht gelöscht – bleibt in der Liste',
    // the list's own states, never folded into «Noch keine Einsätze» (LISTS.1, 17.11.2026)
    loading: 'Einsätze werden geladen …',
    loadFailed: 'Die Einsätze konnten nicht geladen werden.',
    offlineCached: 'Ohne Netz – hier stehen die laufenden Einsätze dieses Geräts. Abgeschlossene braucht den Server.',
    offlineNothing: 'Ohne Netz – die Liste braucht den Server. Auf diesem Gerät ist keine gespeichert.',
    retry: 'Erneut versuchen',
    // the line that names the Einsatz above a lifecycle confirm's buttons (lib/einsatzSubject)
    confirmSubject: 'Zeit Alarmierung {t}',
    confirmSubjectExercise: '{name} · Übung',
    // the filter tile's WORD, its facet (button sweep HEADS.2/.6, 17.11.2026 – it was a bare funnel):
    // «Ernstfall / Übung» and «Einsatzart» are both what KIND of Einsatz
    filterWord: 'Art',
    // the Einsatz closed (or closed again) last, on top (owner pick UX journeys B3·26, 25.11.2026)
    groupLastClosed: 'Zuletzt abgeschlossen',
  },
  // Abschluss-Assistent — the guided closing ritual over the EXISTING views. Every small
  // incident is a training run on the big-incident tool (practice rationale, 2026-07-08).
  abschluss: {
    closing: 'Einsatz wird abgeschlossen …',
    leftEarly: 'bis {t}',
    steps: {
      zeiten: 'Einsatzende',
      anwesenheit: 'Anwesenheit',
      mittel: 'Material',
      einsatzleiter: 'Einsatzleiter',
      kontaktperson: 'Kontaktperson',
      kurzbericht: 'Kurzbericht',
      rueckmeldung: 'Rückmeldung ELZ',
      abweichungen: 'Abweichungen',
    },
    ausgerueckt: 'Ausgerückt',
    ende: 'Einsatzende',
    // «anwesend», the word the chooser and the Anwesenheit head use for this count (29.09.2026) —
    // «erfasst» beside «anwesend» read as two different numbers
    personen: '{n} anwesend',
    von: 'von',
    bis: 'bis',
    mittelCount: (n: number) => (n === 1 ? '1 Position' : `${n} Positionen`),
    mittelNone: 'Nichts verwendet',
    complete: 'Einsatz abschliessen',
    // the Rapport head's folded tile (phone): it keeps a word, never a bare glyph
    completeShort: 'Abschliessen',
    backToRapport: 'Zurück zum Rapport',
    confirmTitle: 'Einsatz abschliessen',
    confirmMsg: 'Der Einsatz wird abgeschlossen und das Einsatzende festgehalten. Danach nur noch lesen und unterschreiben – für Korrekturen wieder öffnen.',
    confirmBtn: 'Abschliessen',
    // …und wenn noch etwas offen ist, sagt es der Knopf. Abschliessen ist erlaubt – das ist der
    // Ort, an dem das ausgesprochen wird, statt hinter einem gleich beschrifteten Knopf.
    confirmAnyway: 'Trotzdem abschliessen',
    /* Ein Atemschutz-Trupp, der beim Abschluss noch ANGEMELDET ist (24.09.2026, D1 ⑦): typisch
       der Sicherungstrupp, der bereitstand und nie hinein musste. Vor der eigentlichen Frage
       gestellt; «nicht eingesetzt» ist derselbe Abschluss wie auf der Karte (Trupp … nicht
       eingesetzt). */
    registeredOne: '1 Trupp noch angemeldet ({list}).',
    registeredMany: '{n} Trupps noch angemeldet ({list}).',
    registeredSafety: '{name}, Sicherungstrupp',
    registeredToBoard: 'Zu den Trupps',
    registeredTitle: 'Noch angemeldet',
    // the button names the Trupp and says the close comes after (owner pick UX journeys B2·15,
    // 25.11.2026 – «Als «nicht eingesetzt» schliessen» read as closing the Einsatz)
    registeredStandDown: '{who} nicht eingesetzt – weiter',
    // Trupps, die beim Abschluss noch DRIN sind: eine eigene, erste Frage
    insideOne: '1 Trupp unter Atemschutz drin',
    insideMany: '{n} Trupps unter Atemschutz drin',
    insidePlainOne: '1 Trupp im Einsatz',
    insidePlainMany: '{n} Trupps im Einsatz',
    insideOtherOne: '1 weiterer Trupp im Einsatz',
    insideOtherMany: '{n} weitere Trupps im Einsatz',
    insideTrupp: 'Trupp {no}',
    insideClose: 'Trotzdem abschliessen',
    crewStatusUnknown: 'Truppstatus unbekannt',
    crewStatusUnknownBody: 'Die Atemschutztafel konnte nicht gelesen werden. Es können noch Trupps drin sein. Mit dem Abschluss endet ihre Überwachung auf allen Geräten.',
    checkCrewsAgain: 'Truppstatus erneut prüfen',
    insideTitle: 'Trupps noch drin',
    // …ohne einen Trupp unter Atemschutz (Verkehr, Pikett)
    insidePlainTitle: 'Trupps noch im Einsatz',
    // …für wen die Trupps nicht schreibbar sind (Rolle el): kein «Zu den Trupps», dafür wer raus meldet
    boardNotYours: 'Raus melden kann nur, wer die Trupps führt.',
    watchEnds: 'Mit dem Abschluss endet die Überwachung dieser Trupps auf allen Geräten.',
    // die sichere, fokussierte Antwort auf der Liste der offenen Punkte
    confirmBack: 'Zurück',
    // the pre-filled Einsatzende row: «Einsatzende · jetzt 23:41 Uhr», written with the close (a
    // time of day says «Uhr», owner pick UX journeys B2·43, 25.11.2026)
    endeNow: 'jetzt {t} Uhr',
    // what an Abschluss left in the media queue stands in the Meldeleiste while it is there — it
    // was the closing toast's second half (S3, 20.10.2026; components/MediaPendingMeldung)
    mediaPendingTitle: '{n} Foto/Audio von «{title}» noch nicht synchronisiert',
    mediaPendingSub: 'Bleiben auf diesem Gerät gespeichert und werden beim nächsten Öffnen synchronisiert.',
    mediaPendingDismiss: 'Ausblenden',
    failed: 'Abschluss nicht bestätigt – Status prüfen',
    corrected: 'Stunden korrigiert: {name}',
    attendanceRemoved: '{name} Anwesenheit entfernt',
    // the close sheet's first open point while neither a PDF nor a finished print exists (M5 · A,
    // 17.11.2026); an edit after the paper makes it «noch nicht erstellt» again
    reportMissing: 'Rapport noch nicht erstellt',
    // open Pendenzen in the close's «Noch offen» (owner pick UX journeys B2·9, 25.11.2026)
    pendenzOpenOne: '1 Pendenz offen',
    pendenzOpenMany: '{n} Pendenzen offen',
    // …and a paper made before the Nachtrag of a reopened Einsatz (owner pick UX journeys B3·18,
    // 25.11.2026, lib/reportNachtrag)
    reportBeforeNachtrag: 'Rapport von {t} – vor dem Nachtrag',
    // the close over an Einsatzende the Rapport already holds: it stays (owner pick UX journeys B3·20,
    // 25.11.2026) – «wieder» on a re-close
    confirmMsgKeep: 'Der Einsatz wird abgeschlossen. Das Einsatzende bleibt {t} – wie im Rapport. Danach nur noch lesen und unterschreiben – für Korrekturen wieder öffnen.',
    confirmMsgKeepAgain: 'Der Einsatz wird wieder abgeschlossen. Das Einsatzende bleibt {t} – wie im Rapport. Danach nur noch lesen und unterschreiben – für Korrekturen wieder öffnen.',
    // the receipt of a close on the launcher, until «Ausblenden» (owner pick UX journeys B2·13,
    // 25.11.2026; components/ClosedReceiptMeldung)
    closedTitle: 'Einsatz abgeschlossen',
    closedEnde: 'Einsatzende {t}',
    closedReport: 'Einsatzrapport erstellt {t}',
    closedOpenRapport: 'Rapport öffnen',
    // «Noch angemeldet» with several Trupps: the button counts them (B2·15)
    registeredStandDownMany: '{n} Trupps nicht eingesetzt – weiter',
    // …and the line over the buttons that says where the Einsatz really closes (B2·15)
    registeredNext: 'Danach folgt «Einsatz abschliessen» – erst dort schliesst der Einsatz.',
  },
  // sync the roster with the configured personnel source
  personnelSync: {
    title: 'Personal mit {provider} abgleichen',
    queryFailed: '{provider} nicht abgefragt',
    syncFailed: 'Personalabgleich fehlgeschlagen – erneut versuchen',
    stillRunning: 'Abgleich läuft noch – die Liste gleich nochmals laden',
    countNew: 'neu',
    countUpdated: 'aktualisiert',
    countUnchanged: 'unverändert',
    countStale: 'nicht mehr bei {provider}',
    querying: '{provider} wird abgefragt …',
    done: 'Personalabgleich abgeschlossen.',
    resultCreated: '{n} neu angelegt',
    resultUpdated: '{n} aktualisiert',
    resultReactivated: ' (davon {n} reaktiviert)',
    resultUnchanged: '{n} unverändert',
    resultDeactivated: '{n} deaktiviert',
    staleHide: '{n} nicht mehr bei {provider} vorhandene Personen ausblenden (bleiben für alte Einsätze erhalten, werden nicht gelöscht)',
    syncing: 'Wird abgeglichen …',
    sync: 'Abgleichen',
  },
  // PlanPicker (manually pick an Einsatzobjekt)
  planPicker: {
    searchPlaceholder: 'Name oder Adresse suchen …',
    autoNextObject: 'Automatisch nächstes Objekt',
    loading: 'Objekte werden geladen …',
    loadFailed: 'Objekte konnten nicht geladen werden.',
    noObject: 'Kein Objekt gefunden.',
    planOne: 'Plan',
    planMany: 'Pläne',
    mapNote: 'Koordinaten teils ungenau – Liste ist massgebend.',
    mapUnavailable: 'Kartenbild nicht verfügbar.',
    hideMap: 'Karte ausblenden',
    showMap: 'Karte einblenden',
  },
  // time-travel replay scrubber (ReplayBar)
  replay: {
    stateFailed: 'Dieser Stand liess sich nicht laden.',
    vehiclesFailed: 'Fahrzeuge nicht geladen.',
    region: 'Verlauf-Wiedergabe',
    banner: 'VERLAUF · WIEDERGABE',
    subtitle: 'Schreibgeschützte Ansicht der Vergangenheit',
    // a GPS vehicle of the past whose tracker name was never recorded – the last fallback; the
    // replay names it like the live feed did (lib/replay · vehiclesAt) ({id}: its device id)
    vehicle: 'Fahrzeug {id}',
    backToLive: 'Zurück zu Live',
    loadFailed: 'Verlauf nicht geladen',
    loading: 'Verlauf wird geladen …',
    transport: 'Wiedergabe',
    skipBack: 'Vorheriges Ereignis',
    skipFwd: 'Nächstes Ereignis',
    pause: 'Pause',
    // idle spans: what the playback skips, and what sits on the track as a gap
    skipped: 'übersprungen {span}',
    gapTitle: '{span} ohne Ereignis',
    sinceAlarm: '{span} seit Alarm',
    speed: 'Geschwindigkeit',
    // one more pace beside 1× … 32×: the film of the whole Einsatz
    film: '40 s',
    filmTitle: 'Ganzer Einsatz in 40 Sekunden',
    timepoint: 'Zeitpunkt',
    now: 'Jetzt',
    // Verlaufsspur + mitlaufender Untertitel unter dem Balken
    laneLabel: 'Verlauf',
    captionOpen: 'im Verlauf',
    laneEntries: '{n} Einträge',
    captionNone: 'Kein Eintrag zu diesem Zeitpunkt',
  },
  // The time of the next Rapport (Tafel page «Rapport», box «Zeit») in the head and in the Einsatz
  // card (lib/nextRapport, owner picks 24.12.2026). «Nächster Rapport», never «Rapport» alone:
  // that is the Einsatzrapport.
  nextRapport: {
    // the card's pill, and the head item's name
    label: 'Nächster Rapport {t} Uhr',
    // a tap on the tablet's head item: the words, then where the value comes from
    tap: 'Nächster Rapport · {t} Uhr',
    source: 'Tafel › {page}',
    sourceAt: 'Tafel › {page} · eingetragen {at} Uhr',
  },
} as const
