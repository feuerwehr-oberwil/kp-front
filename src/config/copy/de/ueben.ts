// German copy · «Üben», the practice Einsatz that stays on this device (lib/practice,
// components/ueben). One slice of the canonical `de` catalogue, assembled in ../de.ts — read the
// rules at the top of that file before adding or renaming a key here.

export const uebenCopy = {
  // Owner picks 19.11.2026 and 24.11.2026 (docs/planning, gitignored): an empty sandbox that
  // stays on this device – no tasks, no checks, everything can be tried out.
  ueben: {
    /** the menu row (both menus): opens the Übungsplatz */
    menu: 'Üben',
    // the Übungsplatz's card – its title is also the practice Einsatz's title
    idleTitle: 'Übungsplatz',
    idleText: 'Zum Ausprobieren, nur auf diesem Gerät – kein anderes Gerät und keine Einsatzliste sieht ihn.',
    more: 'Mehr',
    restart: 'Neu beginnen',
    leave: 'Übungsplatz verlassen',
    // «Neu beginnen» asks first
    restartTitle: 'Übungsplatz neu beginnen?',
    restartMessage: 'Der Übungsplatz wird geleert: Karte, Verlauf, Trupps und Rapport. Echte Einsätze sind nicht betroffen.',
    restartConfirm: 'Neu beginnen',
    // the head pill's sync word on the practice Einsatz: nothing is synchronised, by design
    localOnly: 'Nur auf diesem Gerät',
  },
} as const
