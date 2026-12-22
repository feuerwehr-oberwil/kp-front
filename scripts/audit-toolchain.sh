#!/usr/bin/env bash
# The two guards of the temporary Picomatch exception in pnpm-workspace.yaml (`just ci-frontend`,
# a required check): it expires, and it covers development tooling only. The audit of the whole
# tree runs daily in .github/workflows/upstream-apis.yml, where a new advisory opens an issue
# instead of turning every PR red.
set -euo pipefail

# GHSA-fc5q-39xc-vjpf: this parser runs on repository patterns in development and CI.
# Remove the exception when a patched version is available. Expiry is enforced in UTC.
if [[ $(date -u +%F) > 2026-12-31 ]]; then
  echo "Picomatch audit exception expired on 2027-01-01 UTC. Review the upstream fix." >&2
  exit 1
fi
production_paths=$(pnpm why --prod picomatch)
if [[ -n "$production_paths" ]]; then
  echo "The Picomatch exception only covers development tooling. Production paths:" >&2
  echo "$production_paths" >&2
  exit 1
fi
