import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const script = fileURLToPath(new URL('./audit-toolchain.sh', import.meta.url))
const shell = `
  date() { [[ "$*" == "-u +%F" ]] && echo "$TEST_DATE"; }
  pnpm() {
    case "$*" in
      "why --prod picomatch") echo "$PRODUCTION_TREE" ;;
      *) return 2 ;;
    esac
  }
  source "$1"
`

function audit(day, productionTree = '') {
  return spawnSync('bash', ['-c', shell, 'audit-test', script], {
    encoding: 'utf8', env: { ...process.env, TEST_DATE: day, PRODUCTION_TREE: productionTree },
  })
}

describe('development-only Picomatch exception', () => {
  it('passes on the last covered UTC day', () => {
    expect(audit('2026-12-31').status).toBe(0)
  })

  it('expires when the first uncovered UTC day starts', () => {
    const result = audit('2027-01-01')
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('2027-01-01')
  })

  it('rejects production use even on the last covered day', () => {
    const result = audit('2026-12-31', 'app → dependency → picomatch')
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Production paths')
  })
})
