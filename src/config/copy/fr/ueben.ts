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
  },
}
