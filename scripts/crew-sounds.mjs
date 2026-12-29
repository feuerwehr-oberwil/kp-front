// Makes the ringtones of the crew alarm, src/assets/crew-sounds/*.wav: `node scripts/crew-sounds.mjs`.
// Both phone apps ship these files. Everything is computed here, so they are free of other people's rights.
// 28 s, because an iPhone plays its own default sound instead of a file of 30 s or more. Android repeats them,
// so each one ends where it began. The partials lie between 1 and 4 kHz, where a phone's speaker is loud.
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const RATE = 16000
export const SECONDS = 28
export const folder = fileURLToPath(new URL('../src/assets/crew-sounds/', import.meta.url))

const TAU = 2 * Math.PI
/** Sum of overtones [multiple, strength, shift] of a running phase (in turns), below half the sample rate. */
const tone = (phase, hz, partials) => partials.reduce((sum, [n, a, shift = 0]) => (hz * n < RATE * 0.45 ? sum + a * Math.sin(TAU * (phase * n + shift)) : sum), 0)
/** 1 inside [0, length], with 4 ms ramps so that nothing clicks. */
const gate = (t, length) => Math.max(0, Math.min(1, t / 0.004, (length - t) / 0.004))
const brass = [[1, 0.6], [2, 0.8], [3, 1], [4, 0.9], [5, 0.7], [6, 0.5], [7, 0.4], [8, 0.3]]

/** One period per sound: its length in seconds (28 s is a whole number of them) and the signal in it. */
const sounds = {
  // six beeps in 0.8 s, a short gap: the pattern of a fire service pager
  pager: [1, (t) => (t < 0.804 ? gate(t % 0.134, 0.084) * tone(2300 * t, 2300, [[1, 1], [3, 0.33]]) : 0)],
  // 600 → 1500 → 600 Hz in 4 s; the phase is the integral of that, a whole number of turns per period
  siren: [4, (t) => {
    const hz = 1050 - 450 * Math.cos((TAU * t) / 4)
    return tone(1050 * t - ((450 * 4) / TAU) * Math.sin((TAU * t) / 4), hz, [[1, 1], [2, 0.6], [3, 0.4]])
  }],
  // the two tones of a fire engine
  horn: [2, (t) => (t < 1 ? gate(t, 1) * tone(435 * t, 435, brass) : gate(t - 1, 1) * tone(585 * (t - 1), 585, brass))],
  // four strokes a second on a bell of 1100 Hz
  bell: [1, (t) => {
    const s = t % 0.25
    return gate(s, 0.25) * [[1, 1, 5], [2.01, 0.8, 7], [2.74, 0.7, 9], [3.76, 0.4, 12]].reduce((sum, [n, a, fall]) => sum + a * Math.exp(-fall * s) * Math.sin(TAU * 1100 * n * s), 0)
  }],
  // a rough low buzz, twice short and once long; the shifts spread its peaks, which makes it louder
  buzzer: [2, (t) => [[0, 0.3], [0.4, 0.3], [0.8, 0.9]].reduce((sum, [from, length]) =>
    sum + gate(t - from, length) * tone(220 * (t - from), 220, Array.from({ length: 24 }, (_, i) => [i + 1, i < 4 ? 0.4 : 1 / Math.sqrt(i - 2), (i * i) / 48])), 0)],
}
export const ids = Object.keys(sounds)

/** Computed at four times the rate: what tanh adds above the file's range would come back as wrong tones. */
const FINE = 4
const low = Array.from({ length: 129 }, (_, i) => {
  const x = (i - 64) / FINE
  return (x === 0 ? 1 : Math.sin(Math.PI * x * 0.92) / (Math.PI * x * 0.92)) * (0.5 + 0.5 * Math.cos((Math.PI * (i - 64)) / 65))
})

/** Mono, 16 bit. Pressed together with tanh: louder at the same peak, and never clipped. */
export function wav(id) {
  const [period, signal] = sounds[id]
  const n = period * RATE * FINE
  const raw = Array.from({ length: n }, (_, i) => signal(i / RATE / FINE))
  const top = raw.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
  const pressed = raw.map((v) => Math.tanh((2.5 * v) / top))
  const one = Array.from({ length: n / FINE }, (_, i) => low.reduce((sum, a, k) => sum + a * pressed[(i * FINE + k - 64 + n) % n], 0))
  const peak = one.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
  const samples = one.map((v) => Math.round((32767 * 0.95 * v) / peak))
  const size = RATE * SECONDS * 2
  const file = Buffer.alloc(44 + size)
  file.write('RIFF', 0); file.writeUInt32LE(36 + size, 4); file.write('WAVEfmt ', 8); file.writeUInt32LE(16, 16)
  file.writeUInt16LE(1, 20); file.writeUInt16LE(1, 22); file.writeUInt32LE(RATE, 24); file.writeUInt32LE(RATE * 2, 28)
  file.writeUInt16LE(2, 32); file.writeUInt16LE(16, 34); file.write('data', 36); file.writeUInt32LE(size, 40)
  for (let i = 0; i < RATE * SECONDS; i++) file.writeInt16LE(samples[i % samples.length], 44 + i * 2)
  return file
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(folder, { recursive: true })
  for (const id of ids) writeFileSync(`${folder}${id}.wav`, wav(id))
}
