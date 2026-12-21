// French copy · «Üben», the practice Einsatz that stays on this device.
// One slice of the `fr` overlay, assembled in ../fr.ts; the German base is ../de/ueben.ts.

import type { Copy, Localizable } from '../index'

export const uebenCopy: Localizable<Pick<Copy, 'ueben'>> = {
  ueben: {
    menu: 'S’exercer',
    idleTitle: 'Terrain d’exercice',
    idleText: 'Pour essayer, sur cet appareil uniquement – aucun autre appareil ni aucune liste d’interventions ne le voit.',
    more: 'Plus',
    restart: 'Recommencer',
    leave: 'Quitter le terrain d’exercice',
    restartTitle: 'Recommencer le terrain d’exercice ?',
    restartMessage: 'Le terrain d’exercice est vidé : carte, journal, équipes et rapport. Les vraies interventions ne sont pas touchées.',
    restartConfirm: 'Recommencer',
    localOnly: 'Sur cet appareil uniquement',
    player: {
      title: 'L’app en clips',
      progress: '{seen} clips vus sur {total} · {min} min',
      where: 'Chapitre {ch} sur {chapters} · {chapter} · Clip {n} sur {clips}',
      next: 'Suivant : {clip}',
      nextIn: 'Suite dans {seconds} s',
      nextNow: 'Continuer',
      cancel: 'Annuler',
      prev: 'Retour à {clip}',
      tryIt: 'Essayer soi-même',
      close: 'Fermer',
      play: 'Lire',
      pause: 'Pause',
      step: 'Étape {n} sur {steps}',
      speed: 'Vitesse',
      soundOff: 'Couper le son',
      soundOn: 'Activer le son',
      fullscreen: 'Plein écran',
      // «UT» in the bar: the clip's subtitles on or off (aria-label = the full word)
      subtitles: 'Sous-titres',
      subtitlesShort: 'ST',
      seen: 'vu',
      search: 'Rechercher dans les clips',
      searchClear: 'Effacer la recherche',
      searchNone: 'Aucun clip trouvé.',
      turn: 'Tourne ton téléphone à l’horizontale. Les clips montrent la tablette et sont trop petits en mode portrait.',
      loading: 'Chargement des clips …',
      failed: 'Les clips sont inaccessibles pour le moment.',
      retry: 'Réessayer',
      helpLink: 'Voir le clip',
      brand: 'KP Front',
    },
  },
}
