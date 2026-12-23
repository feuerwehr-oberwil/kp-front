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
}

/** Both stores want it inside the app: on the first screen and in the foot of the app menu. */
export const PRIVACY_URL = 'https://github.com/feuerwehr-oberwil/kp-front/blob/main/PRIVACY.md'
