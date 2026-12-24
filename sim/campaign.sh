#!/usr/bin/env bash
# One campaign of the engine simulator (test B3), run as a chain of short processes.
#
#   sim/campaign.sh <out-folder> <first-seed> <stop-at> [<chunk-minutes>]
#   <stop-at> is a time as `date -d` reads it, with the day: "2027-01-31 06:00"
#
# Why a chain: the heap of the test worker grows by about 50 KB per run (the cause was not
# examined), so one process meets the 4 GB heap limit of node after about 80,000 runs. Each
# chunk is a new process that goes on at the next seed.
#
# The stop rule is the one of the test, counted over the whole chain: 2,000,000 command steps
# (SIM_STOP_STEPS) without a new kind of failure, or the stop time. The settings come from the
# environment (SIM_KNOWN, SIM_CLIENTS, SIM_LINKS, SIM_COMMANDS, SIM_RUNS).
#
# Each chunk runs inside `unshare -rn` (no network but loopback). Files: <out>/k<n>/seeds.tsv,
# counters.json, failure-seed-<n>.json, run.log; <out>/cell.json holds the totals.
#
# Exit 0: the campaign ended by its stop rule or its stop time; the failures are in cell.json.
# Exit 1: a chunk ended with no seed, so the simulator did not start.
set -u
out=$1 seed=$2 stop_at=$3 chunk_minutes=${4:-1}
stop_steps=${SIM_STOP_STEPS:-2000000}
mkdir -p "$out"
cd "$(dirname "$0")/.."

totals() {
  python3 - "$out" "$stop_steps" <<'EOF'
import glob, json, sys
out, stop_steps = sys.argv[1], int(sys.argv[2])
rows = []
for f in glob.glob(f'{out}/seeds.tsv') + glob.glob(f'{out}/k*/seeds.tsv'):
    rows += [line.rstrip('\n').split('\t') for line in open(f)]
rows.sort(key=lambda r: r[0])
steps = runs = failures = at_last_new = 0
classes = {}
for r in rows:
    runs += int(r[2]); steps += int(r[3])
    if r[5] == 'FAIL':
        failures += 1
        if r[7] not in classes: at_last_new = steps
        classes[r[7]] = classes.get(r[7], 0) + 1
last_seed = max((int(r[1]) for r in rows), default=None)
cell = {'seeds': len(rows), 'runs': runs, 'commandSteps': steps, 'failures': failures, 'classes': classes,
        'stepsSinceLastNewClass': steps - at_last_new, 'lastSeed': last_seed,
        'stop': steps - at_last_new >= stop_steps}
json.dump(cell, open(f'{out}/cell.json', 'w'), indent=1)
print(last_seed if last_seed is not None else '-', int(cell['stop']))
EOF
}

n=0
while :; do
  read -r last stop < <(totals)
  [ "$last" != - ] && seed=$((last + 1))
  [ "$stop" = 1 ] && { echo "stop rule: $stop_steps command steps without a new failure class"; break; }
  [ "$(date +%s)" -ge "$(date -d "$stop_at" +%s)" ] && { echo "stop time $stop_at"; break; }
  n=$((n + 1)); while [ -e "$out/k$n" ]; do n=$((n + 1)); done
  mkdir -p "$out/k$n"
  SIM_OUT="$out/k$n" SIM_SEED=$seed SIM_RUNS=${SIM_RUNS:-200} SIM_MINUTES=$chunk_minutes SIM_STOP_STEPS=$stop_steps \
    timeout $((chunk_minutes * 60 + 600)) unshare -rn pnpm exec vitest run --config sim/vitest.config.ts sim/engine.sim.test.ts -t B3 \
    > "$out/k$n/run.log" 2>&1
  echo "exit $?" >> "$out/k$n/run.log"
  grep -q 'heap out of memory\|Killed' "$out/k$n/run.log" && echo "chunk k$n: the process ran out of memory (not a failure of the engine)"
  # A chunk that ends with no seed did not start (no `unshare`, a broken test file): the next one
  # would start at the same seed and end the same way, until the stop time. Totals so far stay.
  if [ ! -s "$out/k$n/seeds.tsv" ]; then
    echo "chunk k$n ended with no seed: the simulator did not start. See $out/k$n/run.log" >&2
    exit 1
  fi
done
totals > /dev/null
cat "$out/cell.json"
