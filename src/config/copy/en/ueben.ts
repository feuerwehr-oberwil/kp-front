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
    player: {
      title: 'The app in clips',
      progress: '{seen} of {total} clips watched · {min} min',
      where: 'Chapter {ch} of {chapters} · {chapter} · Clip {n} of {clips}',
      next: 'Next: {clip}',
      nextIn: 'Next in {seconds} s',
      nextNow: 'Play now',
      cancel: 'Cancel',
      prev: 'Back to {clip}',
      tryIt: 'Try it yourself',
      close: 'Close',
      play: 'Play',
      pause: 'Pause',
      step: 'Step {n} of {steps}',
      speed: 'Speed',
      soundOff: 'Sound off',
      soundOn: 'Sound on',
      fullscreen: 'Full screen',
      // «UT» in the bar: the clip's subtitles on or off (aria-label = the full word)
      subtitles: 'Subtitles',
      subtitlesShort: 'CC',
      seen: 'watched',
      search: 'Search the clips',
      searchClear: 'Clear search',
      searchNone: 'No clip says that.',
      turn: 'Turn your phone sideways – the clips show a tablet and are too small upright.',
      loading: 'Loading clips …',
      failed: 'The clips cannot be reached right now.',
      retry: 'Try again',
      helpLink: 'Watch the clip',
      brand: 'KP Front',
    },
  },
}
