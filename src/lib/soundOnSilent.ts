// The iPhone's silent switch. The browser's sound follows it by default, so the Atemschutz alarm was
// mute on a silent iPhone (owner pick, 24.12.2026: it always sounds). While an alarm sounds the page
// says «playback», which iOS plays on silent too. That also stops the music of other apps, so the
// page goes back to «auto» with the last alarm.
//
// For the microphone it stays «auto», from before it is asked for: with «playback» iOS refuses it
// (WebKit · MediaDevices::getUserMedia), and it sounds on silent anyway while a page records.
//
// Safari 16.4 and the iPhone app only – elsewhere there is no such object, and Android's media
// volume does not follow the ringer.
type AudioSession = { type: 'auto' | 'playback' }

const alarms = new Set<object>()
let takes = 0

function apply() {
  const session = (navigator as Navigator & { audioSession?: AudioSession }).audioSession
  if (session) session.type = alarms.size && !takes ? 'playback' : 'auto'
}

/** `alarm` starts or stops to sound (lib/alarm · Alarm). */
export function soundOnSilent(alarm: object, sounding: boolean): void {
  if (sounding) alarms.add(alarm)
  else alarms.delete(alarm)
  apply()
}

/** Call before the microphone is asked for, and the returned function once it is given back (lib/micTake). */
export function microphoneInUse(): () => void {
  takes++
  apply()
  let over = false
  return () => {
    if (over) return
    over = true
    takes--
    apply()
  }
}
