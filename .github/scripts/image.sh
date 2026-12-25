#!/usr/bin/env bash
# This commit's production image, built on the runner that drives it (ci.yml · the browser jobs), in
# two halves that do not wait for each other:
#
#   image.sh backend <base.tar>   the Dockerfile's `runtime` stage: the backend over its packages. The
#                                 packages (stage `runtime-deps`) come from <base.tar>, out of the
#                                 Actions cache; without the file they are installed here (+60 s)
#   image.sh whole <spa-dir>      the finished image; <spa-dir> (actions/spa) takes the place of the
#                                 `frontend` stage
#
# The job `dockerfile` builds the same Dockerfile from end to end with nothing in the place of a stage.
set -euo pipefail

base=ghcr.io/feuerwehr-oberwil/kp-front:runtime-deps # as actions/build-image tags the stage
case "${1:-}" in
  backend)
    if [ -f "$2" ]; then docker load --quiet --input "$2"; rm "$2"
    else docker build --target runtime-deps --tag "$base" .; fi
    docker build --build-context "runtime-deps=docker-image://$base" --target runtime .
    ;;
  whole)
    docker build --build-context "runtime-deps=docker-image://$base" --build-context "frontend=$2" \
      --build-arg "RUNTIME_GIT_SHA=$GITHUB_SHA" --tag ghcr.io/feuerwehr-oberwil/kp-front:ci .
    ;;
  *) echo "usage: image.sh backend <base.tar> | whole <spa-dir>" >&2; exit 2 ;;
esac
