// German copy · «Karte & Objekte», the station reference viewer outside an Einsatz.
// One slice of the canonical `de` catalogue, assembled in ../de.ts — read the rules at the
// top of that file before adding or renaming a key here.

export const karteCopy = {
  // docs/karte-objekte.md. The design (owner, 16.10.2026): no title in the bar, the one panel
  // left on a tablet and as a sheet on a phone, objects as red outlines with a name tag. Every
  // register fact carries «Register-Hinweis». What the station did NOT record is not said at all:
  // the «Keine Gefahrenangaben …» closing line went (owner, 20.10.2026 — «knowing that there could
  // be something but it isn't filled doesn't help anyone in case of an emergency»).
  karte: {
    title: 'Karte & Objekte',
    // «Einsatz verlassen» (owner, 17.10.2026): the Einsatz menu's door to the viewer (panels/AppMenuRows).
    // «verlassen» must never read as closing — the sub line says the Einsatz runs on.
    leave: 'Einsatz verlassen',
    leaveSub: 'Läuft weiter – zur Karte',
    leaveBack: 'Läuft weiter – zurück zu {where}',
    backAt: 'Wieder bei {where}',
    // the menu button at the top left (review round 5, owner: not «Einsätze» — the station's short
    // name or mark, `identity.shortName` / the uploaded logo; neither → the menu symbol)
    menu: 'Menü',
    menuLabel: 'Menü – {name}',
    einsaetzeBadge: 'Offene Einsätze: {n}',
    runningOpen: 'Einsatz öffnen: {t}',
    // the chip's «+N» (owner's pick 6A, sweep F.2): every OTHER open Einsatz and Übung; it opens the menu
    runningMore: 'Weitere offen: {n} – Menü öffnen',
    // search
    searchPlaceholder: 'Adresse, Objekt oder Koordinaten …',
    searchOpen: 'Suchen',
    searchObjects: 'Objekte',
    searchAddresses: 'Adressen',
    // the PlanPicker's noun for the same catalogue (incident · noObject) – one catalogue, one noun
    searchNoObject: 'Kein Objekt gefunden.',
    searchNoAddress: 'Keine Adresse gefunden.',
    searchMinChars: 'Adressen ab 3 Zeichen.',
    searchOffline: 'Ohne Netz – nur Objekte auf diesem Gerät. Adressen nur mit Netz.',
    searchFailed: 'Adresssuche nicht erreichbar. Die Objekte kommen von diesem Gerät.',
    searchHint: 'Name, Adresse oder Stichwort – z. B. «Schulhaus».',
    searchFoot: 'Koordinaten teils ungenau – Liste ist massgebend.',
    addressKind: 'Adresse',
    noCoords: 'ohne Koordinaten',
    kind: { einsatzobjekt: 'Einsatzobjekt', objekt: 'Objekt' },
    // the panel's heads
    building: 'Gebäude',
    buildingNoAddress: 'Gebäude ohne Adresse',
    buildingNoObject: 'Kein Objekt erfasst',
    // the switch under the head after a tap on an object's building (Karte Haus round 1 · variant A):
    // the whole object, or only the building that was tapped («Dieses Gebäude» until the register names it)
    compassHoldHint: 'Kompass lange drücken: zum eigenen Standort (ohne Standort: ganzes Gebiet einpassen).',
    level: 'Objekt oder Gebäude',
    levelObject: 'Objekt',
    levelHouse: 'Dieses Gebäude',
    partOf: 'Teil von {name}',
    pin: 'Gesetzter Punkt',
    pinNear: 'bei {a} (ca. {m} m)',
    pinLabelNear: 'bei {a}',
    pinNoAddress: 'Keine Adresse in der Nähe',
    pinOffline: 'Adresse offline nicht ermittelt',
    addressLoading: 'Adresse wird gesucht …',
    // the actions, last in the panel
    startVisit: 'Objektbesuch',
    // «Melden» (owner R2): something is wrong or missing here — starts the station's Fehlermeldung
    startReport: 'Melden',
    // notes and the object's own facts
    approxHead: 'Keine Koordinaten im Katalog.',
    approxBody: 'Lage aus der Adresse – ungefähr. Vor Ort prüfen.',
    approxTag: 'ungefähr',
    pinNote: 'Kein Objekt an diesem Punkt.',
    pinEmpty: 'Hier ist nichts erfasst – keine Adresse, kein Objekt in der Nähe.',
    pinBuilding: 'Gebäude an diesem Punkt',
    pinBuildingSub: 'Registerangaben ansehen',
    copyCoords: 'Koordinaten kopieren',
    copied: 'Kopiert',
    // plans
    plansTitle: 'Pläne & Module',
    georefFailed: 'Der Objektplan liess sich nicht auf die Karte legen.',
    // a numbered module's name wherever a plan is named – rail, chooser, the object's tiles, a visit
    // (owner, review round 4 and 27.10.2026; lib/navRail · planLabel). A sub-slot says its own word.
    planRow: 'Modul {m}',
    floorsRow: 'Gebäude',
    backToMap: 'Zurück',
    // over an open plan (lib/planSharpness): the sharper picture of this view is still coming / cannot come
    planSharpening: 'Schärfere Ansicht wird geladen …',
    planSharpOffline: 'Schärfere Ansicht nur mit Netz',
    planSharpFailed: 'Schärfere Ansicht nicht geladen – die einfache bleibt',
    floorsFailed: 'Die Geschosse liessen sich nicht laden.',
    floorFailed: 'Dieses Geschoss liess sich nicht zeichnen.',
    // offline (docs/karte-objekte.md · Offline): «●» only for what this device really holds
    onDevice: 'auf diesem Gerät',
    planOnDevice: 'Auf diesem Gerät',
    planOnlineOnly: 'Nur mit Netz',
    planNotStored: 'Nicht auf diesem Gerät gespeichert',
    railNotStored: '{t} – nicht auf diesem Gerät',
    planOfflineMissing: 'Ohne Netz – dieser Plan ist auf diesem Gerät nicht gespeichert.',
    floorsOfflineMissing: 'Ohne Netz – die Geschosse sind auf diesem Gerät nicht gespeichert.',
    floorsPartOffline: 'Nicht alle Geschosse sind auf diesem Gerät gespeichert – hier fehlen welche.',
    // Gebäude laut Register
    registerTitle: 'Gebäude laut Register',
    registerError: 'Gebäuderegister gerade nicht erreichbar. Das heisst nicht, dass es nichts zu wissen gibt.',
    registerOffline: 'Registerangaben für diesen Ort sind nicht auf diesem Gerät gespeichert.',
    registerNone: 'Kein Eintrag im Gebäuderegister für diese Stelle.',
    registerOff: 'Diese Station fragt das Gebäuderegister nicht ab.',
    registerOutside: 'Ausserhalb der Schweiz – kein Gebäuderegister.',
    registerEmpty: 'Keine Angaben im Register.',
    registerOther: 'Registereintrag {a}, nicht {b}',
    registerCached: 'gespeichert {d}',
    retry: 'Erneut versuchen',
    // In der Nähe
    nearTitle: 'In der Nähe',
    nearHydrant: 'Hydrant',
    // a hydrant row: its sub line the direction from the place
    compass: ['nördlich', 'nordöstlich', 'östlich', 'südöstlich', 'südlich', 'südwestlich', 'westlich', 'nordwestlich'],
    // the mouse over a hydrant on the map: «39 m südlich von Storchenweg 4»
    hydrantFrom: '{m} {dir} von {place}',
    nearNote: 'Nach Luftlinie. Ein Objekt in der Nähe gehört nicht unbedingt zu diesem Gebäude.',
    nearNone: 'Keine Objekte in der Nähe.',
    // Objektbesuche
    visitsTitle: 'Objektbesuche',
    visitsNever: 'Noch nie besucht.',
    visitsReadOnly: 'Mit diesem Konto kannst du Besuche lesen, aber nicht erfassen.',
    visitsUnavailable: 'Besuche gerade nicht abrufbar.',
    visitNoDefects: 'keine Mängel',
    visitDefectOne: '1 Mangel',
    visitDefects: '{n} Mängel',
    visitDraft: 'Entwurf',
    visitNoChecklist: 'Ohne Checkliste',
    visitsOffline: 'Objektbesuche brauchen Netz.',
    visitsLast: 'Zuletzt: {c} · {d}',
    // tools
    // …Short: the rail tile's word (ToolRail · short); the long form stays the tile's title – equal
    // where it fits, shorter where a translation does not
    tools: { pin: 'Punkt setzen', measure: 'Messen', erg: 'Gefahrgut', layers: 'Ebenen', map: 'Karte', pinShort: 'Punkt setzen', ergShort: 'Gefahrgut' },
    pinHint: 'Auf die Karte tippen, um einen Punkt zu setzen.',
    ergUn: 'UN-Nr.',
    ergPlaceholder: 'z. B. 1203',
    ergUnLong: 'UN-Nummer, z. B. 1203',
    ergOffline: 'Offline verfügbar – UN/ADR und ERG liegen auf dem Gerät.',
    ergCenter: 'Auf die Karte tippen, um den Mittelpunkt zu versetzen.',
    ergCenterFirst: 'Auf die Karte tippen für den Mittelpunkt.',
    // Ebenen
    layersOwn: 'Was hier ein- und ausgeschaltet wird, gilt nur für Karte & Objekte – nicht für einen Einsatz.',
    layerGroupStation: 'Station',
    layerObjects: 'Objekte',
    layerObjectsSub: 'Gebäude und Gebäudegruppen der Station',
    // «Unterirdische Bauten» (backend app/underground): on by default, part of «Standard» — also the
    // Einsatz's Ebenen row (lib/underground · undergroundLayerDef: label + group «Station»)
    layerUnderground: 'Unterirdische Bauten',
    layerUndergroundSub: 'Tiefgaragen, Schutzräume, Tunnel … · amtliche Vermessung',
    layerUndergroundCount: '{n} Bauten · amtliche Vermessung',
    layerUndergroundLoading: 'Wird geladen …',
    layerUndergroundNone: 'Nicht verfügbar – noch nicht geladen oder nicht eingerichtet',
    layerGroupPlans: 'Pläne',
    layerPlan: 'Plan ({plan}) · {name}',
    layerPlanSub: 'Von der Station freigegeben',
    // the catalogue itself
    loading: 'Objekte werden geladen …',
    loadFailed: 'Objekte liessen sich nicht laden.',
    fromDevice: 'Objekte vom Gerät · Stand {d}',
    noCatalogue: 'Noch keine Objekte auf diesem Gerät.',
    // the bar's offline chip and the Offline part of «Dieses Gerät» (mockup s-j7-3; M9)
    offlineChip: 'Offline',
    offlineChipTitle: 'Offline – was auf diesem Gerät liegt',
    basemapSub: 'Offline – Objekte werden ohne Karte gezeigt',
    basemapAction: 'Was offline da ist',
    device: {
      // «Alarm auf diesem Gerät» (3am sweep §1, 23.10.2026): the four readiness rows, their
      // one-tap fixes, the Testalarm, the opt-out, and the Karte home's nudge card
      alarm: {
        title: 'Alarm auf diesem Gerät',
        unavailable: 'Alarm-Benachrichtigungen sind hier nicht verfügbar.',
        unchecked: 'Mitteilungen lassen sich gerade nicht prüfen.',
        installed: 'Als App installiert',
        installedSub: { installed: 'vom Startbildschirm', browser: 'im Browser geöffnet – als App zuverlässiger', browserIos: 'im Browser geöffnet – Alarme nur in der installierten App' },
        install: 'Installieren',
        permission: 'Benachrichtigung',
        permissionSub: { granted: 'erlaubt', ask: 'vom Gerät noch nicht erlaubt', denied: 'abgelehnt – erlauben unter {path}', afterInstall: 'erst in der installierten App' },
        allow: 'Erlauben',
        subscription: 'Alarm-Abo',
        subscriptionSub: { subscribed: 'erneuert am {d}', stale: 'seit {d} nicht erneuert – läuft aus', none: 'nicht registriert' },
        renew: 'Erneuern',
        session: 'Anmeldung',
        sessionSub: { valid: 'gültig bis {d}', soon: 'läuft am {d} ab – Öffnen der App verlängert', gone: 'abgelaufen – neu anmelden', unknown: 'Dauer unbekannt' },
        test: 'Testalarm senden',
        ready: 'Mitteilungen eingerichtet',
        notReady: 'Mitteilungen fehlen',
        testedOn: 'Test gesendet am {d}',
        testedShort: 'Test gesendet {d}',
        neverShort: 'kein Test gesendet',
        hintOne: '1 Hinweis',
        hintMany: '{n} Hinweise',
        missingOne: '1 Punkt fehlt',
        missingMany: '{n} Punkte fehlen',
        testShort: 'Testalarm',
        showAll: 'Alle Punkte zeigen',
        hideAll: 'Punkte ausblenden',
        testNever: 'Noch kein Test gesendet',
        // on a phone: lock it first, or the test only shows that the open app gets it. The app cannot
        // read the silent switch, so the answer names it (owner, 24.12.2026: «because it was silent»)
        testLock: 'Gerät jetzt sperren – der Testalarm kommt in {n} Sekunden',
        testSoon: 'Der Testalarm kommt in {n} Sekunden',
        testSent: 'Testalarm gesendet – Empfang auf diesem Gerät prüfen',
        testSentPhone: 'Testalarm gesendet. Kein Ton? Auf «Lautlos» kommt die Mitteilung ohne Ton.',
        testWait: 'Kein Testalarm gesendet – bitte eine Minute warten',
        testUnknown: 'Kam der Testalarm an? Der Server hat nicht geantwortet.',
        testUnregistered: 'Gerät nicht registriert – Benachrichtigung und Alarm-Abo prüfen',
        testFailed: 'Testalarm liess sich nicht senden',
        optOut: 'Mitteilungen ausschalten',
        optOutSub: 'Mitteilungen aus – jederzeit wieder einschaltbar',
        // the undo toast after the opt-out, card and rows alike (sweep 09.11.2026, UX.8)
        optOutDone: 'Mitteilungen auf diesem Gerät aus',
        optedOut: 'Mitteilungen aus',
        optedOutSub: 'Alarme in der offenen App bleiben aktiv',
        optIn: 'Einschalten',
        nudgeRed: 'Mitteilungen fehlen',
        nudgeCheck: 'Testalarm auf diesem Gerät prüfen',
        nudgeCheckOld: 'Testalarm erneut prüfen',
        later: 'Später',
        state: { ok: 'in Ordnung', warn: 'Hinweis', red: 'fehlt' },
        role: 'Konto',
        // the fifth row for an account «Neuer Einsatz» does not wake (el, viewer – rare-user round M2, 17.11.2026)
        roleSub: '{r} · nur Atemschutz-Alarme, kein «Neuer Einsatz»',
        // the Karte head's readiness sign (karte/AlarmReadiness · AlarmReadyPill, owner pick B3·6, 25.11.2026):
        // green while the last alarm poll is under 60 s old, red when it fails; a tap opens the details
        pillReady: 'Alarmabruf aktiv',
        pillDown: 'Alarmabruf unterbrochen',
        pillDetails: 'Alarmbereitschaft dieses Geräts',
        connection: 'Verbindung',
        connectionOk: 'holt Alarme ab · zuletzt {t}',
        connectionDown: 'keine Antwort vom Server seit {t}',
        connectionNever: 'noch keine Antwort vom Server',
      },
      leadOffline: 'Offline. Karte & Objekte zeigt, was wirklich auf diesem Gerät liegt.',
      leadOnline: 'Was ohne Netz zur Verfügung stünde.',
      catalogue: 'Objektkatalog',
      catalogueSub: '{n} Objekte · suchbar ohne Netz',
      catalogueSubOne: '1 Objekt · suchbar ohne Netz',
      catalogueStand: 'Stand {d}',
      catalogueNone: 'Noch nicht auf diesem Gerät – einmal mit Netz öffnen',
      map: 'Karte',
      mapAll: 'Dieser Ausschnitt ist gespeichert',
      mapPart: 'Dieser Ausschnitt nur teilweise',
      mapPartOffline: 'Dieser Ausschnitt nur teilweise – ohne Karte schraffiert',
      mapNone: 'Für diesen Ausschnitt keine Karte gespeichert',
      mapFar: 'Zum Prüfen näher heranzoomen',
      mapUnknown: 'Nicht prüfbar – nur mit Netz angenommen',
      plans: 'Pläne',
      plansAll: 'alle {total} Pläne',
      plansPart: '{n} von {total} Plänen · zuletzt angesehene',
      plansNone: 'keiner von {total} Plänen · nur mit Netz',
      plansEmpty: 'Keine Pläne im Katalog',
      plansUnknown: 'Nicht prüfbar – nur mit Netz angenommen',
      buildings: 'Gebäuderegister',
      buildingsSome: '{n} zuletzt angesehene Gebäude',
      buildingsOne: '1 zuletzt angesehenes Gebäude',
      buildingsNone: 'Noch keines gespeichert · nur mit Netz',
      hazmat: 'Gefahrgut (UN/ADR)',
      hazmatSub: 'bereit',
      address: 'Adresssuche',
      weather: 'Wetter · Fahrzeuge',
      addressCount: '{n} Adressen · suchbar ohne Netz',
      addressCountShort: '{n} Adressen',
      onlineOnly: 'nur mit Netz',
      storage: 'Gerätespeicher',
      storageFree: '{free} frei',
      storageLow: '{free} frei · knapp',
      browserTab: 'Im Browser kann das Gerät Gespeichertes jederzeit löschen. Für offline die App installieren.',
      foot: 'Die ganze Station wird nicht heruntergeladen (mehrere GB). Gezielt Objekte oder Gebiete für offline speichern: später.',
      lampWord: { device: 'auf diesem Gerät', part: 'teilweise auf diesem Gerät', online: 'nur mit Netz' },
      buildingCount: '{n} Gebäude · ohne Netz',
    },
    // the running chip while it says a live Einsatz's Atemschutz alarm (round 2b, 13.11.2026): its
    // accessible name; the chip shows «⚠ <title> · 2 Alarme» (atemschutz.overdueBadge)
    alarmChipOpen: 'Atemschutz-Alarm in {t}: {names} – zum Trupp',
    deviceAddresses: 'Adressen auf diesem Gerät',
    deviceObjects: 'Objekte auf diesem Gerät',
    // typed coordinates (lib/coordParse): the group head and the quiet line of their one result row –
    // the same in the search here, in «Adresse» of the Einsatz form and in the admin's «Lage korrigieren»
    searchCoords: 'Koordinaten',
    searchCoordsHint: 'Tippen setzt den Punkt auf der Karte.',
  },
}
