// German copy · the Gebäude card and floors.
// One slice of the canonical `de` catalogue, assembled in ../de.ts — read the rules at the
// top of that file before adding or renaming a key here.

export const buildingCopy = {
  // The Gebäude card under the Einsatz card in the incident menu (BuildingCard, KP Front F5):
  // federal register hints (GWR, BFE) + the Einsatzobjekt's own Modul-1 notes. «Register-
  // Hinweis», never «Fakt»: the register can be years behind the building.
  building: {
    title: 'Gebäude',
    hint: 'Register-Hinweis',
    hintTitle: 'Aus den Bundesregistern (GWR, BFE) – kann veraltet oder unvollständig sein. Vor Ort prüfen.',
    floors: '{n} Geschosse',
    floorsOne: '1 Geschoss',
    flats: '{n} Wohnungen',
    flatsOne: '1 Wohnung',
    year: 'Baujahr {y}',
    period: 'Bauperiode {p}',
    shelter: 'Schutzraum',
    heating: 'Heizung {e}',
    hotWater: 'Warmwasser {e}',
    pv: 'PV {kw}',
    pvBare: 'PV',
    pvTitle: 'Photovoltaik im BFE-Register{since} – kann fehlen, auch wenn eine Anlage da ist',
    pvSince: ', in Betrieb seit {d}',
    kw: '{n} kW',
    // what makes the heat, next to the fuel: «Heizung Gas, Heizkessel für mehrere Gebäude»
    systemWith: '{e}, {d}',
    generatorShared: '{g} für mehrere Gebäude',
    sharedOnly: 'für mehrere Gebäude',
    generator: {
      heat_pump: 'Wärmepumpe',
      solar_thermal: 'Solarthermie',
      boiler: 'Heizkessel',
      stove: 'Ofen',
      chp: 'Blockheizkraftwerk',
      electric_storage: 'Speicherheizung',
      electric_direct: 'Direktheizung',
      heat_exchanger: 'Wärmetauscher',
      electric_boiler: 'Elektroboiler',
    },
    // the Gebäudeklasse – what kind of building, in the crew's words
    buildingClass: {
      single_family: 'Einfamilienhaus',
      two_family: 'Zweifamilienhaus',
      multi_family: 'Mehrfamilienhaus',
      home: 'Heim',
      hotel: 'Hotel',
      office: 'Bürogebäude',
      retail: 'Verkauf',
      restaurant: 'Restaurant',
      transport: 'Verkehrsgebäude',
      garage: 'Garage',
      industry: 'Industrie',
      storage: 'Lager / Silo',
      culture: 'Kultur / Freizeit',
      school: 'Schule',
      hospital: 'Spital',
      sports_hall: 'Sporthalle',
      farm: 'Landwirtschaft',
      church: 'Kirche',
      monument: 'Denkmal',
      collective: 'Kollektivunterkunft',
    },
    // the flats per storey, folded into the Wohnungen chip: «9 Wohnungen · EG 3 · 1. OG 6 (Maisonette) · 2–4 Zi.»
    storeyGround: 'EG',
    storeyUp: '{n}. OG',
    storeyDown: '{n}. UG',
    storeyFlats: '{s} {n}',
    storeyMaisonette: '{p} (Maisonette)',
    storeyMaisonettes: '{p} ({m} Maisonette)',
    rooms: '{n} Zi.',
    roomsRange: '{a}–{b} Zi.',
    energy: {
      gas: 'Gas',
      oil: 'Heizöl',
      wood: 'Holz',
      district: 'Fernwärme',
      air: 'Wärmepumpe (Luft)',
      geothermal: 'Wärmepumpe (Erdwärme)',
      water: 'Wärmepumpe (Wasser)',
      electricity: 'Elektro',
      solar: 'Solar',
      waste_heat: 'Abwärme',
      other: 'andere',
    },
    status: {
      planned: 'projektiert',
      approved: 'bewilligt',
      under_construction: 'im Bau',
      unusable: 'nicht nutzbar',
      demolished: 'abgebrochen',
      not_built: 'nicht realisiert',
    },
    // the one line of sources under the chips — every fact names where it came from and when
    srcGwr: 'GWR {a} · Stand {d}',
    srcGwrNoAddr: 'GWR Stand {d}',
    srcGwrDay: 'GWR {d}',
    srcHeating: 'Heizung erfasst {d}',
    srcPv: 'BFE abgefragt {d}',
    srcCached: 'gespeichert {d}',
    measures: 'Sofortmassnahmen',
    remarks: 'Bemerkungen',
    objectNear: '{name} · in der Nähe ({m} m)',
    objectNearNoDist: '{name} · in der Nähe',
    visit: 'Letzter Objektbesuch {d}',
    visitFindings: 'Letzter Objektbesuch {d} · {n} Mängel',
    visitFindingsOne: 'Letzter Objektbesuch {d} · 1 Mangel',
    // an earlier Einsatz at this building: the row, its sheet and how sure the place is
    earlierTitle: 'Hier schon im Einsatz',
    earlierObject: 'Gleiches Objekt',
    earlierAddress: 'Gleiche Adresse – Objekt prüfen',
    earlierNoSummary: 'Kein Kurzbericht erfasst',
    // the chip on the Karte / in the plan's chip row that opens the card (BuildingFloat)
    // not «Gebäude» alone: that word + the storey glyph is the rail's Gebäude tile, a surface – and
    // on the Plan the building tile beside it already says «Gebäude» (button round 17.11.2026)
    chipTitle: 'Gebäude-Info',
    chipLabel: 'Gebäude-Steckbrief öffnen',
    chipLabelHazards: 'Gebäude: {h} – Steckbrief öffnen',
    // the chip's label after «Steckbrief öffnen»: what its count badge counts
    chipMeasuresOne: '1 Sofortmassnahme',
    chipMeasures: '{n} Sofortmassnahmen',
    // the «Messungen» chip and its list of every Messpunkt (ReadingsChip, once one is placed);
    // readingsOnMap = a row's place tag when the point stands on the Karte
    readingsChip: 'Messungen',
    readingsChipLabel: 'Alle Messpunkte zeigen',
    readingsOnMap: 'Karte',
    // the phone TILE's word when no hazard is known (button round 17.11.2026, owner pick 12C): the
    // tile is ⚠ over the hazard words («Heizöl»), or (i) over this word; aria/title stay full
    chipTitleShort: 'Info',
    srcPvBulk: 'BFE · Stand {d}',
    pvUnknown: 'PV unbekannt',
    // the «Personen» chip and its card «Personenübersicht» (PersonsChip): the «Rettung» symbols by
    // Status and the counted collection points, read off the picture (lib/personsOverview).
    // personsChipLabel = the chip's title and name ({n} = persons on a «Rettung» that is not
    // «gerettet»); personsNoStatus = the head of the symbols with no Status
    personsChip: 'Personen',
    personsChipLabel: 'Personenübersicht zeigen – {n} noch nicht gerettet',
    personsTitle: 'Personenübersicht',
    personsSource: 'Abgeleitet von der Karte',
    personsRescues: 'Rettungen – wo gefunden',
    personsOpen: '{n} noch nicht gerettet',
    personsPoints: 'Sammelstellen – wo sie jetzt sind',
    personsNoStatus: 'ohne Status',
    personsSymbolsOne: '1 Symbol',
    personsSymbols: '{n} Symbole',
    personsFoot: 'Die beiden Listen nicht zusammenzählen: dieselbe Person kann in beiden stehen.',
    // the chip's words after the number: «Personen · 1 nicht gerettet»
    personsChipOpen: 'nicht gerettet',
  },
} as const
