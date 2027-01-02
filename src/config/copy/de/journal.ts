// German copy · the Verlauf / journal and error sentences.
// One slice of the canonical `de` catalogue, assembled in ../de.ts — read the rules at the
// top of that file before adding or renaming a key here.

export const journalCopy = {
  journal: {
    delivery: {
      failedTitleOne: '1 Eintrag nicht synchronisiert',
      failedTitle: '{n} Einträge nicht synchronisiert',
      storageTitle: 'Einträge nicht auf diesem Gerät gespeichert',
      storageBody: 'App offen lassen und Einträge herunterladen. Beim Schliessen können diese Einträge verloren gehen.',
      savedBody: 'Auf diesem Gerät gespeichert. Auf anderen Geräten fehlen diese Einträge.',
      retry: 'Erneut versuchen',
      retrying: 'Wird versucht …',
      export: 'Einträge herunterladen',
      short: 'Einträge nicht synchronisiert',
      // 24.09.2026: audit events this ROLE can never write (the `el` phone's Atemschutz alarm) —
      // parked on the device, not an error, but still exportable. No «Erneut versuchen».
      // 22.10.2026 (RBAC S4): also unsynced saves a wider role left on this device (a role change)
      refusedTitleOne: '1 Eintrag für diese Rolle nicht vorgesehen',
      refusedTitle: '{n} Einträge für diese Rolle nicht vorgesehen',
      refusedBody: 'Diese Anmeldung darf diese Einträge nicht synchronisieren – etwa Änderungen von vor einem Rollenwechsel. Sie bleiben auf diesem Gerät und lassen sich herunterladen; der Verlauf ist davon nicht betroffen.',
      // 25.09.2026 (N3): was nach dem Abschluss des Einsatzes noch ankam — nicht übernommen, gesichert
      closedTitleOne: '1 Eintrag nach dem Abschluss nicht übernommen',
      closedTitle: '{n} Einträge nach dem Abschluss nicht übernommen',
      closedBody: 'Der Einsatz war bereits abgeschlossen, als diese Einträge ankamen. Sie stehen nicht im Verlauf, bleiben aber auf diesem Gerät und lassen sich herunterladen. Wird der Einsatz wieder geöffnet, werden sie synchronisiert.',
      // die Statusleuchte, solange solche Einträge nur auf dem Gerät liegen
      closedShort: 'Einträge nach dem Abschluss nicht übernommen – herunterladen',
      // offline, the notice is one calm line (owner pick UX journeys B2·37, 25.11.2026) – and the row that waits says so
      offlineTitleOne: 'Offline · 1 Eintrag nur auf diesem Gerät',
      offlineTitle: 'Offline · {n} Einträge nur auf diesem Gerät',
      offlineLine: 'Wird mit Netz von selbst synchronisiert.',
      exportShort: 'Herunterladen',
      onlyHere: 'nur auf diesem Gerät',
    },
    // a correction that was open when another device closed the Einsatz (KeptCorrectionNotice)
    keptCorrection: {
      title: 'Korrektur nicht übernommen',
      body: 'Der Einsatz wurde abgeschlossen, bevor die Korrektur gespeichert war. Der Text steht nicht im Verlauf und bleibt auf diesem Gerät.',
      copy: 'Text kopieren',
      copied: 'Kopiert',
      copyFailed: 'Nicht kopiert – Text markieren und von Hand kopieren',
      done: 'Erledigt',
      dropped: 'Text entfernt',
    },
    open: 'Verlauf',
    add: 'Eintrag',
    addHint: 'Tippen für Eintrag, halten und auf Sprachnotiz oder Foto schieben',
    // der Tooltip von Verlauf und Eintrag oben, mit ihrer Taste (lib/hotkeys · PANEL_KEY)
    keyTitle: '{label} – Taste {key}',
    title: 'Verlauf',
    empty: 'Noch keine Einträge.',
    surfaceMap: 'Karte',
    surfacePlan: 'Plan',
    replay: 'Wiedergabe starten',
    // activity strip above the list: WHEN something happened, as a position rather than a row
    stripLabel: 'Zeitstrahl – tippen, um zur passenden Stelle zu springen',
    replayHint: 'Karte und Plan zu einem früheren Zeitpunkt abspielen',
    // composer
    // «Verlauf» is the place, «Eintrag» the thing, on every screen (29.09.2026): the door says
    // «Eintrag», the list «Verlauf» — «Journaleintrag» was a third word for the same row.
    // «Einsatzjournal» survives only as the PRINTED section's name (report · journal).
    composerTitle: 'Neuer Eintrag',
    textPlaceholder: 'Was ist passiert? Meldung, Beobachtung, Entscheid …',
    record: 'Aufnehmen',
    recordStop: 'Aufnahme stoppen',
    discardAudio: 'Aufnahme verwerfen',
    // ONE upload button for everything that is picked rather than captured: Bild, Aufnahme,
    // Dokument. What was picked decides where it lands (lib/audioImport · classifyPick).
    attachUpload: 'Datei anhängen',
    // only in the phone apps (lib/native/features · Capture)
    scan: 'Dokument scannen',
    scanName: 'Scan {t}',
    scanFailed: 'Das Dokument konnte nicht gescannt werden.',
    photoNotAllowed: 'Die Kamera ist für KP Front nicht erlaubt.',
    photoFailed: 'Das Foto konnte nicht übernommen werden.',
    dictate: 'Diktieren',
    dictateStop: 'Diktat beenden',
    dictateNotAllowed: 'Mikrofon oder Spracherkennung sind für KP Front nicht erlaubt.',
    dictateFailed: 'Das Diktat konnte nicht starten.',
    dictateNothing: 'Nichts verstanden. Bitte nochmals diktieren.',
    // shared into the phone app from another one (lib/native/useSharedIn)
    sharedIn: 'Geteiltes ist im Verlauf.',
    sharedFailed: 'Geteiltes konnte nicht gelesen werden.',
    sharedKept: 'Geteiltes bleibt auf diesem Gerät.',
    sharedWaiting: 'Geteiltes wartet. Öffne einen Einsatz, um es zu erfassen.',
    attachLabel: 'Datei',
    attachDiscard: 'Datei entfernen',
    attachOpen: 'Datei herunterladen',
    attachTooLarge: 'Datei ist zu gross. Maximum: {max} MB.',
    attachUnsupported: 'Dieser Dateityp wird nicht unterstützt.',
    // ⚠️ Same reason as audioImportDropped below: a picked file cannot be handed back on the
    // next open, so a composer that closes with one on it says so.
    attachDropped: 'Datei «{name}» verworfen – bitte neu auswählen.',
    // ⚠️ A Datei has no plate in the Rapport the way a photo does (the file itself travels in
    // the Beilagen-ZIP), so the printed line NAMES it – otherwise a row that is only a document
    // prints as an empty timestamped line (lib/report · journalRows).
    attachPrint: 'Datei: {names}',
    attachPrintMany: 'Dateien: {names}',
    // one recording per Eintrag – a pick with several audio files keeps the first and says
    // out loud which ones it did not take (no silent loss)
    attachAudioExtra: 'Nur eine Aufnahme pro Eintrag – «{names}» nicht übernommen.',
    // external voice-memo import
    audioClipLabel: 'Sprachnotiz',
    audioImportLabel: 'Audiodatei',
    audioStartLabel: 'Aufnahme begann',
    audioStartHint: 'Startzeit anhand der Audiodatei prüfen.',
    audioStartConfirm: 'Startzeit bestätigen',
    audioImportedNote: 'Audiodatei ({duration})',
    audioDiscardImport: 'Audiodatei verwerfen',
    audioUploading: 'Wird synchronisiert …',
    photoLocating: 'Position wird gelesen …',
    audioOffline: 'Audiodatei anhängen braucht Netz. Datei später erneut auswählen.',
    audioTooLarge: 'Audiodatei ist zu gross. Maximum: {max} MB.',
    audioUnsupported: 'Dieses Audioformat wird nicht unterstützt.',
    audioUploadFailed: 'Audiodatei nicht angehängt – Netz prüfen und erneut versuchen.',
    // ⚠️ Said out loud when the composer closes with an unsaved imported memo on it. Everything
    // else on the sheet is handed back on the next open (lib/draftKeep); this one cannot be —
    // its preview URL is released on close and the file itself is up to 100 MB.
    audioImportDropped: 'Audiodatei «{name}» verworfen – neu auswählen.',
    // audio player (Durchhören)
    playerOpen: 'Durchhören',
    editEntry: 'Text bearbeiten',
    removeEntry: 'Eintrag löschen',
    entryRemoved: 'Eintrag gelöscht',
    playerEntryHere: 'Eintrag an dieser Stelle',
    playerEntryPlaceholder: 'Was war zu hören? Meldung, Entscheid …',
    playerEntries: 'Einträge in dieser Aufnahme',
    playerNoEntries: 'Noch keine Einträge in diesem Zeitfenster.',
    playerSkipBack: '15 Sekunden zurück',
    playerSkipFwd: '15 Sekunden vor',
    playerSpeed: 'Wiedergabegeschwindigkeit',
    playerSeek: 'Wiedergabeposition',
    playerOffline: 'Wiedergabe braucht Netz.',
    playerFailed: 'Aufnahme nicht geladen',
    // speech-to-text drafts in the player (fail-closed: button only when konfiguriert)
    sttTranscribe: 'Transkribieren',
    sttRunning: 'Transkription läuft … Das kann einige Minuten dauern.',
    sttFailed: 'Nicht transkribiert: {error}',
    sttFailedPlain: 'Nicht transkribiert',
    sttBanner: '{n} Entwürfe erkannt – prüfen und übernehmen.',
    sttTakeAll: 'Alle übernehmen',
    sttTake: 'Übernehmen',
    sttDismiss: 'Verwerfen',
    sttEmpty: 'Keine Sprache erkannt.',
    photo: 'Foto',
    photoNote: 'Foto',
    photoOpen: 'Foto gross ansehen',
    discardPhoto: 'Foto verwerfen',
    // offline media upload queue — status chip on a Verlauf row whose photo/audio is not yet
    // on the server (captured offline; will upload automatically when reconnected). The Rapport's
    // Beilage and the Objektbesuch say the same words (duck sweep FEEDBACK.7: «Wird geladen» read
    // as a download)
    mediaPending: 'noch nicht synchronisiert',
    mediaFailed: 'Nicht synchronisiert',
    // rows appended after the Einsatzende (archive → reopen, the correction path)
    nachtrag: 'Nachtrag',
    // a hand-written line corrected later (append-only patch — both wordings stay in the record).
    // The row's footnotes are sentence case (hill climb C13, 05.11.2026) — no uppercase eyebrow.
    corrected: 'Korrigiert {t} Uhr',
    /**
     * Eine Zeile, die die App wiederholt hat, während sich nichts änderte — zusammengefasst auf
     * die erste, mit ihrer Zahl (lib/verlauf · repeatRuns).
     *
     * ⚠️ Die Zahl ist die GESAMTZAHL, nicht die Zahl der Wiederholungen (04.09., Feldtest
     * Manuel). «2× wiederholt» liess beides zu – zwei Vorkommen oder eine plus zwei –, und auf
     * dem Rapport steht für dieselbe Zeile «2×». Ein Wort für eine Zahl: hier wie dort ist es,
     * wie oft die Meldung insgesamt im Protokoll steht.
     */
    repeated: 'Insgesamt {n}×',
    repeatedTitle: 'So oft steht diese Meldung insgesamt im Protokoll – jede einzelne bleibt erhalten.',
    correctHint: 'Der ursprüngliche Wortlaut bleibt im Protokoll.',
    // die Zeile kam über den Atemschutz-Link herein — von einem Handy, das nur die Tafel
    // bedient und darum bewusst nach keinem Namen gefragt wurde (types · TimelineEvent.via)
    viaAtemschutzLink: 'Trupps-Link',
    viaAtemschutzLinkTitle: 'Eingetragen über den Trupps-Link.',
    // ── the row's detail sheet (owner's pick 8, sweep E.4): the message is the title, a meta line
    // under it «16:30:56 · Sofortmassnahme · von Hand erfasst» (time · Art/Bereich · Quelle), then a
    // fact table for what the meta line does not say ──
    // ⚠️ Only lines with an answer are printed. A sheet of «–» teaches nothing and turns the one
    // fact that IS there (a correction, a repeat) into something to hunt for.
    // …written by hand vs. logged by the app — the meta line's last part, so lower case. The second
    // is why the pen is missing on that row, so the sheet says it (and the hint under it) rather
    // than leaving an operator tapping a button that is not there.
    detailSourceManual: 'von Hand erfasst',
    detailSourceSystem: 'von der App erfasst',
    detailSourceSystemHint: 'Systemzeilen sind nicht bearbeitbar',
    detailAttachments: 'Fotos',
    detailAttachmentsN: '{n} Fotos',
    detailAttachmentsOne: 'Ein Foto',
    detailCorrected: 'Korrigiert',
    // the FIRST wording, kept by the append-only patch chain (lib/journalStore · display)
    detailCorrectedFirst: 'ursprünglich: {text}',
    detailRepeated: 'Wiederholt',
    detailRepeatedN: 'Insgesamt {n}× bis {t} Uhr',
    detailNachtrag: 'Nachtrag',
    detailNachtragHint: 'nach Einsatzende erfasst',
    // system row appended when a three-way sync merge saw BOTH sides (KP tablet and
    // QR-Erfassung/server) change the SAME person's attendance to different values —
    // last-writer-wins stays, but the divergence is said, not silent (append-only record)
    // ⚠️ Says WHAT diverged, not that something did. «Abweichende Angaben wurden zusammengeführt»
    // left the reader with a name and an instruction and nothing to check: the usual case is two
    // Funktionen on the same person, and that is a sentence, not a mystery. The merge itself is
    // unchanged (last writer wins) — this row only reports it.
    attendanceConflict: 'Anwesenheit {name}: {what} – bitte prüfen.',
    // ⚠️ BEIDE Funktionen, und keine davon als «verworfen». Wer das liest, muss entscheiden,
    // welche stimmt – dafür braucht er beide nebeneinander. Welche gerade im Datensatz steht,
    // ist eine Folge der Zusammenführung (jüngste gewinnt) und nicht die Frage, die sich stellt.
    /* ⚠️ Diese Bruchstücke stehen NIE für sich: sie werden mit « · » aneinandergereiht und in
       `attendanceConflict` eingesetzt, das «Anwesenheit {name}: » bereits davorgeschrieben hat.
       Jedes von ihnen sagte das Wort «erfasst» noch einmal, und der Status sagte «Anwesenheit»
       noch einmal – gedruckt kam «Anwesenheit Stich Markus: Anwesenheit abweichend erfasst ·
       unterschiedliche Zeiten erfasst – bitte prüfen.» heraus (03.09.). Was doppelt dasteht,
       steht hier nicht mehr. */
    attendanceConflictTwoNotes: 'zwei Funktionen – «{a}» und «{b}»',
    // eine Seite trug keine – dann gibt es nichts zu vergleichen, nur eine zu prüfen
    attendanceConflictOneNote: 'Funktion «{a}» nur auf einem Gerät',
    attendanceConflictStatus: 'Status abweichend',
    attendanceConflictOrt: 'Standort abweichend',
    attendanceConflictTimes: 'unterschiedliche Zeiten',
    // nothing above matched — an entry gained a field this row does not know about yet
    attendanceConflictOther: 'abweichende Angaben zusammengeführt',
    /* ⚠️ Eine Abweichung wird ENTSCHIEDEN, nicht bloss quittiert (04.09., Rapport-Review). Der
       Rapport vom 03.09. wurde um 11:41 mit drei offenen «bitte prüfen»-Zeilen abgeschlossen –
       und ein Warnhinweis im Verlauf beweist nicht, dass jemand hingeschaut hat. Die Auflösung
       ist eine eigene, angehängte Zeile: sie nennt, was übernommen wurde und wer es entschieden
       hat, und lässt die Zeile stehen, die gewarnt hat. */
    attendanceConflictResolved: 'Abweichung {name} geprüft – {taken}, {by}',
    attendanceConflictByUnknown: 'ohne Namen',
    // die zwei Seiten, wo bekannt beim Namen genannt – siehe attendanceConflict · sideLabel
    attendanceConflictFromKp: 'Angabe vom Kommandoposten',
    attendanceConflictFromCapture: 'Angabe vom Erfassungsblatt',
    attendanceConflictKeepBoth: 'beide Angaben stimmen so',
    attendanceConflictOpenEnd: 'offen',
    // die Knöpfe auf der Karte
    attendanceConflictTake: '{side} übernehmen',
    attendanceConflictKeep: 'Beide stimmen so',
    attendanceConflictOpenCount: '{n} offen',
    // system row appended when a three-way sync merge saw BOTH sides change the SAME
    // Atemschutz-Trupp concurrently (e.g. Druckmeldung on the tablet, Funkkontakt on the
    // phone). Unlike attendance the merge is field-level and drops nothing — the row exists
    // because two devices wrote one SCBA record at once, and that gets human eyes.
    truppConflict: 'Atemschutz {name}: Änderungen von zwei Geräten zusammengeführt – bitte prüfen.',
    tafelConflict: 'Tafel «{page}» · {where}: auf zwei Geräten gleichzeitig geändert – «{kept}» gilt (später), «{lost}» überschrieben. Bitte prüfen.',
    tafelRemovedKept: 'Tafel «{page}»: auf einem Gerät entfernt, auf einem anderen danach noch beschrieben – die Seite bleibt. Bitte prüfen.',
    tafelRemovedLost: 'Tafel «{page}» entfernt – auf einem anderen Gerät vorher noch geschrieben: {cells}. Bitte prüfen.',
    // a map object both devices changed in the same fact (lib/mergeWorkspace · mergeTacticalBodies)
    objectConflict: 'Karte «{name}»: auf zwei Geräten gleichzeitig geändert – die später übermittelte Änderung gilt. Bitte prüfen.',
    quickPhrasesAria: 'Textbausteine',
    typeLabel: 'Art',
    // «Info» is the normal case and prints NO badge — a badge on every row is wallpaper. The
    // words come from the Führungsrhythmus (BGV Behelf Schadenplatz).
    // ⚠️ ONE spelling. There used to be a short form («Sofort») for the composer's chips and the
    // full word for the Verlauf, so the chip you pressed and the line it wrote named two
    // different things. «Sofortmassnahme» is a doctrine word — abbreviating it is what made the
    // chip read as a hurry rather than as a kind of entry.
    entryTypes: { info: 'Info', auftrag: 'Auftrag', sofort: 'Sofortmassnahme' } as Record<string, string>,
    send: 'Erfassen',
    saved: 'Eintrag erfasst',
    // audio-note transcript editing (Verlauf row)
    transcriptPlaceholder: 'Transkript ergänzen',
    transcriptSave: 'Speichern',
    transcriptEdit: 'Transkript bearbeiten',
    transcriptAdd: 'Transkript ergänzen',
    // ── the clock beside the ring: when this entry has to come back ──
    // ⚠️ There is no «Eintrag · Erinnerung» mode any more (17.08.). An Erinnerung is not a second
    // kind of row, it is an entry that also carries a due time — so these words name a PROPERTY of
    // the entry, not a surface to switch to.
    // ⚠️ The arrow is a WORD-shaped suggestion, not a control: it inserts « → » and nothing else.
    arrowTitle: 'Pfeil einsetzen – wer an wen',
    arrowBackTitle: 'Pfeil einsetzen – wer von wem',
    // a time of day says «Uhr» (owner pick UX journeys B2·43, 25.11.2026)
    dueSetTitle: 'Erinnert um {t} Uhr',
    dueExactTitle: 'Erinnern um',
    dayToday: 'Heute',
    dayTomorrow: 'Morgen',
    duePast: 'Zeitpunkt liegt in der Vergangenheit',
    reminderExact: 'Uhrzeit …',
    reminderChips: [10, 30, 60] as number[],
    reminderTomorrow: ' · morgen',
    reminderSaved: 'Erinnerung gesetzt',
    // ⚠️ The row a reminder writes WHEN IT IS SET. It used to carry the bare reminder text, so
    // the Verlauf held «Lüfter prüfen» among a hundred other lines and the only row that said
    // the word «Erinnerung» was the one saying it had been done — the record showed an answer
    // with no question. The Fälligkeit belongs in it too: what was decided at 21:40 was not
    // «Lüfter prüfen», it was «Lüfter prüfen, um 22:10».
    reminderCreated: 'Erinnerung gesetzt für {t}: {text}',
    // due banner + actions
    dueTitle: 'Erinnerung fällig',
    dueOne: 'Erinnerung fällig',
    dueDone: 'Erledigt',
    dueSnooze: '+10 min',
    dueOpen: 'In Verlauf öffnen',
    openCount: '{n} offen',
    // the Pendenzen box's foot strip while rows lie below its fold: how many («6 offen» above,
    // three in view – «3 weitere» says where the other three are)
    pinnedMoreBelow: '{n} weitere',
    // ⚠️ Offene Erinnerungen are held at the TOP of the Verlauf, out of chronological order.
    // Everything else in this list is where it happened, because the Verlauf is the record —
    // but a Wiedervorlage is the one row that is about the FUTURE, and on a busy Einsatz it
    // was thirty rows up within ten minutes. Held here it cannot be scrolled past; the row it
    // came from stays in its place in the chronology, this is a second view of it.
    openRemindersHead: 'Pendenzen',
    openReminderGo: 'Zum Eintrag springen',
    doneLog: 'Erinnerung erledigt: {text}',
    // «Rückgängig» on an erledigt toast (or ↶) appends this beside the done row — append-only,
    // the done row stays (lib/useReminders · completeReminder)
    reopenLog: 'Erinnerung wieder offen: {text}',
    snoozeLog: 'Erinnerung +{mins} min: {text}',
    // Verlauf reminder row: due label + done toggle (checklist-style)
    dueAtLabel: 'fällig {t}',
    overdueLabel: 'überfällig',
    markDoneTitle: 'Als erledigt markieren',
    // «wieder in …» auf der Erledigt-Zeile — legt eine NEUE Wiedervorlage mit gleichem Text an
    againLabel: 'Nochmals erinnern in:',
    againChip: '{mins} min',
    againTitle: 'In {mins} Minuten wieder daran erinnern',
    againSet: '↻ in {mins} min gesetzt',
    againToast: 'Erinnerung in {mins} min gesetzt',
    againWithdrawn: 'Erinnerung zurückgenommen: {text}',
    // ── the ring key ──────────────────────────────────────────────────────────────────────
    // What the Pendenz ring on a row says – the key lines at the end of the «Art» menu (owner pick
    // 25 B, 17.11.2026; the head's ⓘ «Legende» until then). The menu's rows already name each disc.
    legendPendenzOpen: 'Pendenz offen',
    legendPendenzUrgent: 'Pendenz dringend',
    legendPendenzDone: 'Pendenz erledigt',
    // ── Suche ─────────────────────────────────────────────────────────────────────────────
    // The field in the list row under the head, always in view (owner pick 25 B, 17.11.2026).
    // Filters live, with the person search's tolerance
    // (lib/journalSearch): umlauts either way, one typo from four letters, every word must match.
    search: 'Im Verlauf suchen',
    searchPlaceholder: 'Suchen …',
    // «2 von 42» – matching rows of all rows, live while typing
    searchCount: '{n} von {m}',
    // after the shared «Keine Treffer für «{q}».» (copy.noHits): what the search looked in
    searchEmptyHint: 'Gesucht wird im Text sowie in Namen von Personen und Trupps. Ein Tippfehler ist erlaubt.',
    // ── Filter ────────────────────────────────────────────────────────────────────────────
    // The «Art» tile beside the search field (feat 37 · B, 23.09.2026). Its categories are NOT words of its
    // own: they are the Bereiche the disc, the legend and the Rapport's «Bereich» column already
    // say (entryTypes, noteChip, report · areaLage …), so nothing is named twice. The ticks
    // OR together and AND with the search (lib/journalFilter).
    filter: 'Verlauf filtern',
    filterArt: 'Art des Eintrags',
    filterArea: 'Bereich',
    filterAll: 'Alle',
    // after the shared «Keine Einträge in dieser Auswahl.» (copy.filterNoHits): the way out
    filterEmptyHint: '«Alle zeigen» hebt den Filter auf.',
    // ── Pendenzen ─────────────────────────────────────────────────────────────────────────
    // an undatierte Pendenz never called itself an Erinnerung, so its done row must not either
    pendenzDoneLog: 'Pendenz erledigt: {text}',
    pendenzReopenLog: 'Pendenz wieder offen: {text}',
    // Meldungen ON a Pendenz — written in the ORDINARY composer, opened from the item's row
    noteOnTitle: 'Meldung',
    noteOnLabel: 'zu ',
    // The «Pendenz» button's menu (owner pick UX journeys B2·40, 25.11.2026): one question – does this
    // line stay open, and when does it come back? – with «Meldung zu» as the heading of its last
    // block, so «a new open item» and «a report on an existing one» read as the same kind of answer.
    linkPendenzTitle: 'Meldung zu',
    pendenzNotOpen: 'Keine Pendenz',
    noteChip: 'Pendenz',
    noteOpen: 'Meldung erfassen',
    // the list's time column: when it was raised. Tapping it swaps the whole column to the age —
    // «seit wann läuft das» is the question, and on a long Einsatz the clock stops answering it.
    // ⚠️ BARE, and short enough for the 38px column the Verlauf's own clock sits in. «vor 32 min»
    // wrapped to three lines there and turned every row into a paragraph. The column is a toggle
    // between two readings of one instant, so the words are not what tells them apart — «21:58»
    // against «32′» could not be confused for each other if they tried.
    openState: 'offen',
    // the Pendenzen block's line under an item: who it is for (its assignee), and the mark of an
    // item typed on the Tafel's «Aufträge / Pendenzen» page — a tap opens that page
    pinnedWer: 'Wer: {wer}',
    fromTafel: 'von der Tafel',
    fromTafelTitle: 'Auf der Tafel eingetragen – tippen öffnet die Seite',
    // the empty Verlauf names the button that fills it, in its own word (WORD.10, duck sweep LISTS.5)
    emptyHint: 'Mit «Eintrag» eine Meldung, einen Auftrag oder ein Foto festhalten.',
    // closing the composer dropped several picked files at once: ONE toast names them all
    // (toast diet, 17.11.2026 – it was one pill per file)
    attachDroppedMany: '{n} Dateien verworfen: {names}. Bitte neu auswählen.',
    sectionRemoved: 'Abschnitt gelöscht',
    markOpenTitle: 'Wieder als offen markieren',
    // the funnel's word is its FACET (HEADS.6) – «Art des Eintrags» is the menu's first group
    filterWord: 'Art',
    // ▶'s visible word in the head (button sweep HEADS.2, 17.11.2026): «Wiedergabe starten» cut the
    // drawer's title to «V…»; `replay` stays its name
    replayWord: 'Wiedergabe',
    legendPendenzOverdue: 'Erinnerung überfällig',
    // the composer's compact row folds Aufnehmen · Datei · Foto into one paper-clip (M9 · A, 17.11.2026) – its name (aria / title)
    attachMenu: 'Anhang',
    // the empty Verlauf says what it is for, to every role (F12, 17.11.2026); a writer gets emptyHint after it
    emptyFor: 'Hier entsteht der Ablauf des Einsatzes, Zeile um Zeile.',
    // the Verlauf door's title / name while Pendenzen are open: it names the button AND what the number
    // counts (W6-01, 17.11.2026) – the box head beside the word «Pendenzen» keeps the short openCount
    openCountDoor: 'Verlauf – {n} Pendenzen offen',
    openCountDoorOne: 'Verlauf – 1 Pendenz offen',
    // the heading over the ring key at the end of the «Art» menu (pick 25 B)
    filterRingHead: 'Pendenzen – was der Ring sagt',
    // the open-Pendenz offer in «Neuer Eintrag» (lib/reminders · suggestPendenzen): words that name
    // the app's own things match half the Verlauf, so they never count as a hit (owner pick UX
    // journeys B2·45, 25.11.2026 – «Trupp» offered to file a Mayday under an old Pendenz)
    pendenzWeakWords: ['Trupp', 'Lage', 'Leitung', 'Gebäude', 'Einsatz', 'Pendenz', 'Meldung', 'Auftrag', 'Info', 'Karte', 'Plan', 'Tafel', 'Verlauf', 'Atemschutz', 'Kontakt', 'Notfall', 'Rapport', 'Mittel', 'Fahrzeug', 'Geschoss', 'Raum', 'Sektor', 'Abschnitt', 'Person', 'Personen'] as string[],
    // …and a sentence with one of these is an emergency: no Pendenz offer at all
    pendenzNeverWords: ['Mayday'] as string[],
    // the composer's ONE «Pendenz» button and its menu (owner pick UX journeys B2·40, 25.11.2026): the
    // clock and the ring became one worded button – a reminder already implies a Pendenz
    pendenzButton: 'Pendenz',
    pendenzButtonTitle: 'Pendenz – {state}',
    pendenzStateNone: 'keine',
    pendenzStateOpen: 'offen',
    pendenzStateUrgent: 'dringend',
    pendenzRemindHead: 'Pendenz – erinnern in',
    pendenzRemindMins: '{n} min',
    pendenzNoRemind: 'Ohne Erinnern',
    pendenzUrgent: 'Dringend',
    // «Zeit korrigieren» in a hand-written row's detail sheet (owner pick UX journeys B2·6, 25.11.2026):
    // the row moves to when it happened, and says so under it – on paper too (report · timeCorrected)
    editTime: 'Zeit korrigieren',
    editTimeTitle: 'Geschehen um',
    editTimeFuture: 'Zeitpunkt liegt in der Zukunft',
    timeCorrected: 'Zeit korrigiert {t} · erfasst {w}',
    detailTimeCorrected: 'Zeit korrigiert',
    detailTimeWritten: 'erfasst {t}',
    // the row's footnotes and its detail line name the device that wrote it (B3·47, lib/deviceName)
    detailDevice: 'auf {device}',
    // the ✕ on a recording or a photo just taken asks: nothing brings either back
    discardAudioAsk: 'Aufnahme verwerfen?',
    discardAudioMsg: 'Eine verworfene Aufnahme lässt sich nicht zurückholen.',
    discardPhotoAsk: 'Foto verwerfen?',
    discardPhotoMsg: 'Ein verworfenes Foto lässt sich nicht zurückholen.',
    discardYes: 'Verwerfen',
    replaceAudioAsk: 'Neu aufnehmen?',
    replaceAudioMsg: 'Die neue Aufnahme ersetzt die bisherige, sobald sie fertig ist.',
    replaceAudioYes: 'Neu aufnehmen',
  },
  // ── The Tafel's «Aufträge / Pendenzen» page (05.11.2026, lib/pendenzenPage) ────────────────
  // A view on the Verlauf's Pendenzen and Erinnerungen: every act on the page appends a Verlauf
  // row in these words, so the record says where it happened.
  tafelPendenzen: {
    createdLog: 'Pendenz von der Tafel ({page}): {text}',
    createdWer: ' · Wer: {wer}',
    createdUrgent: ' · dringend',
    // a correction of Was / Wer / Prio. — `{changes}` joins the parts below with « · »
    editLog: 'Auf der Tafel geändert ({text}): {changes}',
    editWas: 'Was: {v}',
    editWer: 'Wer: {v}',
    editWerCleared: 'Wer entfernt',
    editUrgent: 'dringend',
    editNotUrgent: 'nicht mehr dringend',
    doneLog: 'Erledigt auf der Tafel: {text}',
    reopenLog: 'Auf der Tafel wieder offen: {text}',
    erteilt: 'Erteilt',
    erledigt: 'Erledigt',
    erinnerung: 'Erinnerung',
    overdue: 'überfällig',
    prio: 'Dringend',
    prioOff: 'Als dringend markieren',
    prioOn: 'Dringend – tippen zum Entfernen',
    toVerlauf: 'Im Verlauf zeigen',
    // shown once, under a row just typed on the page: `{by}` is « · Name» or nothing
    saved: 'Als Pendenz im Verlauf eingetragen · {t}{by}',
    newRow: 'Neue Pendenz …',
    empty: 'Noch keine Pendenzen. Eine Zeile hier wird zur Pendenz im Verlauf – und jede Pendenz aus dem Verlauf steht hier.',
    emptyRo: 'Noch keine Pendenzen im Verlauf.',
  },
  errors: {
    updateFailed: 'Nicht wieder geöffnet – der Einsatz bleibt abgeschlossen',
    // a 422 field error the server sent without its own message (lib/api · ApiError.fields)
    invalidValue: 'Ungültiger Wert',
    // the error report's one row past its cap of distinct signatures (lib/reportError)
    moreSignatures: 'weitere Fehlersignaturen (über {n})',
    // network failures, both with ApiError status 0 — the app falls back to its offline caches
    // either way; the wording only tells the operator WHICH kind of dead line they have.
    serverUnreachable: 'Server nicht erreichbar',
    serverUnreachableHint: 'Gespeicherte Einsätze bleiben offline verfügbar.',
    serverTimeout: 'Keine Antwort',
    serverTimeoutHint: 'Keine Antwort erhalten. Gespeicherte Einsätze bleiben offline verfügbar.',
    // a 200 that is not ours: a captive portal or a proxy answered for the server (lib/api · request)
    serverUnexpected: 'Unerwartete Antwort – erneut versuchen',
    // What an HTTP status MEANS, for when the server sent no message of its own (a 502 from the
    // reverse proxy is an HTML page, not our JSON). «HTTP 502» names the plumbing; it doesn't say
    // whether the tablet, the link or the server is at fault, whether waiting helps, or whether
    // the Einsatz data is safe — which is all the operator actually needs at 3am.
    httpUnauthorized: 'Anmeldung abgelaufen',
    httpUnauthorizedHint: 'Bitte neu anmelden.',
    httpForbidden: 'Keine Berechtigung',
    httpForbiddenHint: 'Dieses Konto darf das nicht. Mit einem Konto mit Bearbeitungsrecht anmelden.',
    httpNotFound: 'Nicht gefunden',
    httpNotFoundHint: 'Seite neu laden.',
    httpTooLarge: 'Datei zu gross',
    httpTooLargeHint: 'Datei zu gross – kleinere Datei auswählen.',
    httpStale: 'Seite veraltet',
    httpStaleHint: 'Diese Seite kennt einen älteren Stand. Neu laden und die Änderung wiederholen.',
    httpTooMany: 'Zu viele Versuche',
    httpTooManyHint: 'Kurz warten, dann erneut versuchen.',
    httpRejected: 'Anfrage abgelehnt',
    httpGateway: 'Keine Antwort',
    httpGatewayHint: 'Vermutlich gerade nicht verfügbar – gleich erneut versuchen. Gespeicherte Einsätze bleiben offline verfügbar.',
    httpServerError: 'Fehler bei der Verarbeitung',
    httpServerErrorHint: 'Erneut versuchen – bleibt es, Rückmeldung senden.',
    /** the raw status, kept visible in small print: useless in the moment, decisive on the phone
     *  to whoever runs the server */
    httpCode: 'Fehlercode {code}',
  },
} as const
