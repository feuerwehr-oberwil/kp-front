// German copy · the app's own screens (src/native): which station it belongs to. A part of its own
// outside `Copy`: it is read before any station – and with it a language – is known.

export const stationCopy = {
  title: 'Mit deiner Feuerwehr verbinden',
  intro: 'KP Front läuft auf dem Server deiner Feuerwehr. Diese App braucht einmal seine Adresse.',
  scan: 'QR-Code scannen',
  scanSub: 'Ein Link oder Aushang aus KP Front genügt.',
  type: 'Adresse eingeben',
  typeSub: 'Zum Beispiel front.feuerwehr.ch.',
  demo: 'Demo ansehen',
  demoSub: 'Erfundene Einsätze zum Ausprobieren.',
  back: 'Zurück',
  scanTitle: 'QR-Code scannen',
  scanHint: 'Halte die Kamera auf den QR-Code.',
  scanStarting: 'Kamera startet …',
  scanDenied: 'Die Kamera ist nicht erlaubt. Du kannst die Adresse auch eintippen.',
  scanNoCamera: 'Die Kamera ist nicht verfügbar. Du kannst die Adresse auch eintippen.',
  address: 'Adresse',
  addressPlaceholder: 'front.feuerwehr.ch',
  search: 'Weiter',
  searching: 'Station wird gesucht …',
  searchingDemo: 'Demo wird gestartet. Das kann eine halbe Minute dauern …',
  found: 'Station gefunden',
  unnamed: 'KP Front',
  connect: 'Verbinden',
  other: 'Andere Adresse',
  problem: {
    address: 'Das ist keine gültige Adresse.',
    unreachable: 'Unter {host} antwortet niemand. Prüfe die Adresse und das Netz.',
    other: 'Unter {host} läuft kein KP Front.',
  },
  current: 'Verbunden mit {host}',
  change: 'Station wechseln',
  changeTitle: 'Station wechseln?',
  changeBody: 'Du wirst abgemeldet. Alles, was die App von {host} auf diesem Gerät gespeichert hat, wird gelöscht.',
  changeUnsent: 'Auf diesem Gerät liegen Änderungen, die noch nicht gesendet sind. Sie gehen verloren.',
  changeFailed: 'Nicht alles konnte gelöscht werden. Starte die App neu und versuche es noch einmal.',
  changeConfirm: 'Abmelden und wechseln',
  cancel: 'Abbrechen',
  privacy: 'Datenschutz',
  // Both stores: whoever can write for others agrees to rules first, and can report what others wrote.
  rulesConnect: 'Mit «Verbinden» nimmst du die',
  rulesLogin: 'Mit der Anmeldung nimmst du die',
  rules: 'Regeln für Texte und Fotos',
  rulesAfter: 'an.',
  report: 'Inhalt melden',
  reportSubject: 'KP Front: Inhalt melden ({host})',
  reportTo: 'Deine Meldung geht per Mail an {mail}',
  reportBody: 'Welcher Eintrag oder welches Konto stört dich, und warum? Schreib Einsatz und Uhrzeit dazu, aber keine Personendaten.\n\n',
  licenses: 'Lizenzen',
  licensesSub: 'Offene Software in dieser App',
  licensesFailed: 'Die Liste konnte nicht geladen werden.',
}

/** Both stores want it inside the app: on the first screen and in the foot of the app menu. */
export const PRIVACY_URL = 'https://kp-front.ch/app-datenschutz/'
export const RULES_URL = `${PRIVACY_URL}#regeln`
