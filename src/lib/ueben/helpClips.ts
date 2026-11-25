// «Funktionen & Hilfe» → «Üben»: the clip each help section links to («Clip ansehen», HelpOverlay).
// Keys are the section ids of copy/<locale>/help.ts, values the clip ids of the manifest
// (scripts/ueben-manifest.mjs, «<chapter key>-<clip>»). A section without a clip has no entry.
// An id a re-recording merged away still lands in its chapter (clips · startClip).

export const HELP_CLIPS: Readonly<Record<string, string>> = {
  ueberblick: 'startseite-ueberblick',
  anmelden: 'mehr-anmelden',
  'karte-objekte': 'ausserhalb-ankommen',
  einsatz: 'ausserhalb-einsaetze',
  alarme: 'mehr-alarme',
  navigation: 'startseite-ueberblick',
  lage: 'startseite-s03-lage',
  ebenen: 'startseite-ebenen',
  zeichnen: 'startseite-s04-fahrzeuge',
  wassertransport: 'startseite-wasser-angriff',
  plan: 'gebaeude-plaene',
  atemschutz: 'trupps-anmelden',
  anwesenheit: 'anwesenheit-wer-da',
  mittel: 'material-erfassen',
  zeitplan: 'anwesenheit-zeitplan',
  checkliste: 'checkliste-aufgaben',
  verlauf: 'startseite-verlaufEintrag',
  rapport: 'rapport-selbst',
  links: 'mehr-teilen',
  sync: 'mehr-offline',
  bedienung: 'startseite-einstellungen',
}
