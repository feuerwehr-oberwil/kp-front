// English copy · «Üben», the practice Einsatz that stays on this device.
// One slice of the `en` overlay, assembled in ../en.ts; the German base is ../de/ueben.ts.

import type { Copy, Localizable } from '../index'

export const uebenCopy: Localizable<Pick<Copy, 'ueben'>> = {
  ueben: {
    menu: 'Practice',
    idleTitle: 'Practice site',
    idleText: 'For trying things out, on this device only – no other device and no incident list sees it.',
    more: 'More',
    restart: 'Start over',
    leave: 'Leave the practice site',
    restartTitle: 'Start the practice site over?',
    restartMessage: 'The practice site is emptied: map, log, teams and report. Real incidents are not affected.',
    restartConfirm: 'Start over',
    localOnly: 'On this device only',
  },
}
