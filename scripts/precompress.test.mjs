import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { precompressDir } from './precompress.mjs'

const SCRIPT = Buffer.from("export const unit = 'TLF';\n".repeat(200))

function build() {
  const dir = mkdtempSync(join(tmpdir(), 'precompress-'))
  mkdirSync(join(dir, 'assets'))
  const files = {
    'assets/App-abc.js': SCRIPT,
    'assets/App-abc.js.map': SCRIPT,
    'assets/tiny-abc.js': Buffer.from('x=1'),
    'icons/icon.png': SCRIPT,
    'fonts/a.woff2': SCRIPT,
    'fonts/NotoSans-Bold/0-255.pbf': SCRIPT,
    'index.html': Buffer.from(`<html>${'<p>x</p>'.repeat(300)}</html>`),
    'sw.js': SCRIPT,
  }
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true })
    writeFileSync(join(dir, name), body)
  }
  return dir
}

describe('precompressDir', () => {
  it('writes a .br and a .gz beside each text and glyph file of 1 KiB or more, and nothing else', async () => {
    const dir = build()
    expect(await precompressDir(dir)).toBe(6)
    for (const name of ['assets/App-abc.js', 'fonts/NotoSans-Bold/0-255.pbf', 'sw.js']) {
      expect(brotliDecompressSync(readFileSync(join(dir, `${name}.br`)))).toEqual(SCRIPT)
      expect(gunzipSync(readFileSync(join(dir, `${name}.gz`)))).toEqual(SCRIPT)
    }
    for (const name of ['assets/App-abc.js.map', 'assets/tiny-abc.js', 'icons/icon.png', 'fonts/a.woff2', 'index.html']) {
      expect([existsSync(join(dir, `${name}.br`)), existsSync(join(dir, `${name}.gz`))]).toEqual([false, false])
    }
  })

  it('removes a copy that an earlier build left beside a file that gets none now', async () => {
    const dir = build()
    await precompressDir(dir)
    writeFileSync(join(dir, 'sw.js'), 'x=1') // the file shrank under 1 KiB
    for (const suffix of ['.br', '.gz']) writeFileSync(join(dir, `index.html${suffix}`), 'old')
    expect(await precompressDir(dir)).toBe(4)
    for (const name of ['sw.js', 'index.html']) {
      expect([existsSync(join(dir, `${name}.br`)), existsSync(join(dir, `${name}.gz`))]).toEqual([false, false])
    }
  })

  it('writes the same bytes for the same input', async () => {
    const [a, b] = [build(), build()]
    await precompressDir(a)
    await precompressDir(b)
    for (const suffix of ['.br', '.gz']) {
      expect(readFileSync(join(a, `sw.js${suffix}`))).toEqual(readFileSync(join(b, `sw.js${suffix}`)))
    }
  })
})
