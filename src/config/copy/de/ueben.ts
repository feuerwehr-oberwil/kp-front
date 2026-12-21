// German copy · «Üben», the practice Einsatz that stays on this device (lib/practice,
// components/ueben). One slice of the canonical `de` catalogue, assembled in ../de.ts — read the
// rules at the top of that file before adding or renaming a key here.

export const uebenCopy = {
  // Owner picks 19.11.2026 and 24.11.2026 (docs/planning, gitignored): an empty sandbox that
  // stays on this device – no tasks, no checks, everything can be tried out.
  ueben: {
    /** the menu row (both menus): opens the clip player – or the Übungsplatz, in a build without clips */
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
    // the clip player (components/ueben/UebenPlayer, owner pick A 25.11.2026): «Üben» opens it
    // when this build has clips (appConfig.ueben.clipsUrl); the step sentences are in the video
    player: {
      // the list column's head
      title: 'Die App in Clips',
      // under it: how far this device got (seen = watched to 90 %, lib/ueben/seen)
      progress: '{seen} von {total} Clips gesehen · {min} min',
      // over the clip's title
      where: 'Kapitel {ch} von {chapters} · {chapter} · Clip {n} von {clips}',
      // the two buttons under the video; {clip} = «3.3 Aufträge und Pendenzen»
      next: 'Weiter: {clip}',
      nextIn: 'Weiter in {seconds} s',
      nextNow: 'Jetzt weiter',
      cancel: 'Abbrechen',
      prev: 'Zurück zu {clip}',
      // into the practice Einsatz
      tryIt: 'Selbst ausprobieren',
      close: 'Schliessen',
      // the bar under the video
      play: 'Abspielen',
      pause: 'Anhalten',
      step: 'Schritt {n} von {steps}',
      speed: 'Tempo',
      soundOff: 'Ton aus',
      soundOn: 'Ton an',
      fullscreen: 'Vollbild',
      // «UT» in the bar: the clip's subtitles on or off (aria-label = the full word)
      subtitles: 'Untertitel',
      subtitlesShort: 'UT',
      // the ✓ after a seen clip, for a screen reader
      seen: 'gesehen',
      // the search over the list (clipSearch): titles and what is said in the clips
      search: 'In den Clips suchen',
      searchClear: 'Suche leeren',
      searchNone: 'Kein Clip sagt das.',
      // a phone held upright, under the video: the clips show a tablet
      turn: 'Handy quer halten – die Clips zeigen das Tablet und sind hochkant zu klein.',
      loading: 'Clips werden geladen …',
      failed: 'Die Clips sind gerade nicht erreichbar.',
      retry: 'Nochmals versuchen',
      // the help section's link to its clip (HelpOverlay, lib/ueben/helpClips)
      helpLink: 'Clip ansehen',
      // the website player's link back to the landing page (src/ueben-site)
      brand: 'KP Front',
    },
  },
} as const
