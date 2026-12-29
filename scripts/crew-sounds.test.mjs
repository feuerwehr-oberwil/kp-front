import { readFileSync, readdirSync } from 'node:fs'
import { expect, it } from 'vitest'
import { folder, ids, wav, RATE } from './crew-sounds.mjs'

it.each(ids)('%s is the generated file, under 30 s, loud, not clipped and even at the seam', (id) => {
  const file = readFileSync(`${folder}${id}.wav`)
  expect(file.equals(wav(id))).toBe(true)
  const samples = new Int16Array(file.buffer.slice(file.byteOffset + 44, file.byteOffset + file.length))
  expect(samples.length / RATE).toBeLessThan(30)
  let sum = 0, top = 0, step = 0
  samples.forEach((s, i) => { sum += s * s; top = Math.max(top, Math.abs(s)); step = Math.max(step, i && Math.abs(s - samples[i - 1])) })
  expect(top).toBeLessThan(32700)
  expect(20 * Math.log10(Math.sqrt(sum / samples.length) / 32768)).toBeGreaterThan(-9)
  // Android repeats it: no larger jump there than inside
  expect(Math.abs(samples[0] - samples[samples.length - 1])).toBeLessThanOrEqual(step)
})
it('ships no other file', () => expect(readdirSync(folder).sort()).toEqual(ids.map((id) => `${id}.wav`).sort()))
