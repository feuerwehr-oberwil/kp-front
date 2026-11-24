// Italian copy · «Üben», the practice Einsatz that stays on this device.
// One slice of the `it` overlay, assembled in ../it.ts; the German base is ../de/ueben.ts.

import type { Copy, Localizable } from '../index'

export const uebenCopy: Localizable<Pick<Copy, 'ueben'>> = {
  ueben: {
    menu: 'Esercitarsi',
    idleTitle: 'Campo d’esercizio',
    idleText: 'Per provare, solo su questo dispositivo – nessun altro dispositivo e nessun elenco interventi lo vede.',
    more: 'Altro',
    restart: 'Ricomincia',
    leave: 'Esci dal campo d’esercizio',
    restartTitle: 'Ricominciare il campo d’esercizio?',
    restartMessage: 'Il campo d’esercizio viene svuotato: carta, diario, squadre e rapporto. Gli interventi veri non sono toccati.',
    restartConfirm: 'Ricomincia',
    localOnly: 'Solo su questo dispositivo',
  },
}
