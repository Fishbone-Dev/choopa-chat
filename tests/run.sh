#!/usr/bin/env bash
# Run Choopa Chat's tests.
#   tests/run.sh              all tests, side by side (~1-2 min)
#   tests/run.sh call noise   just those (file names without .test.js)
#   tests/run.sh linux-audio  not in the default run: it switches your real
#                             default audio output for about a second
#   LOSS=15 tests/run.sh share-quality   on a line that loses 15% of packets
#
# The tests stay out of your way:
# - windows open on an invisible screen (a headless KWin with its own Xwayland),
# - their sound goes to a throwaway "Choopa-Tests" virtual sink, never your speakers
#   (tests/audio-guard.js moves back anything that strays; stragglers are muted at the end),
# - test mode (CHOOPA_TEST, set by harness.js) skips notifications, the tray icon and the taskbar badge.
# CHOOPA_TESTS_VISIBLE=1 tests/run.sh   shows the windows on your screen instead (for debugging).
cd "$(dirname "$0")/.."
ELECTRON=node_modules/.bin/electron
# Started from a terminal that Choopa Chat opened, these point at the installed
# AppImage, and a test app that restarts itself would start that instead
unset APPIMAGE APPDIR ARGV0 OWD PORTABLE_EXECUTABLE_FILE

# LOSS=15 tests/run.sh share-quality: the test app runs in a private network (no root
# needed) with 25 ms each way, where that percentage of the big packets (the picture)
# is lost; small ones (sound, the receiver's reports) get through, like a line that
# only loses packets in one direction
lossy() {
  unshare -rn sh -c 'ip link set lo up && ip link add t0 type dummy && ip addr add 10.77.0.1/24 dev t0 && ip link set t0 up &&
    tc qdisc add dev lo root handle 1: prio &&
    tc qdisc add dev lo parent 1:1 netem delay 25ms loss "$1"% &&
    tc qdisc add dev lo parent 1:2 netem delay 25ms && tc qdisc add dev lo parent 1:3 netem delay 25ms &&
    tc filter add dev lo parent 1: protocol ip prio 1 u32 match u16 0x0400 0xfc00 at 2 flowid 1:1 &&
    u=$2 g=$3 && shift 3 && exec unshare -U --map-user="$u" --map-group="$g" "$@"' sh "$LOSS" "$(id -u)" "$(id -g)" "$@"
}

# ---- inside the hidden session: run the tests, write to the log the outer half shows
if [ "$1" = "--inside" ]; then
  shift
  log="$1"; shift
  exec > >(cat >> "$log") 2>&1
fi

names=("$@"); [ ${#names[@]} -eq 0 ] && names=(server boot setup messaging group missed-call call share-quality noise join-reliability share-app)

# Each test runs at the same time as the others (own app, own ports); output is
# shown in order once each one is done.
run_one() {
  local n="$1" i="$2" f="tests/$1.test.js"
  if grep -q "require('./harness')" "$f"; then
    SECONDS=0
    ${LOSS:+lossy} env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 PULSE_SINK="${PULSE_SINK:-}" CHOOPA_TEST_PORT=$((48000 + i * 100)) \
      ${LOSS:+CHOOPA_TEST_LOSS=$LOSS} timeout 300 "$ELECTRON" --ozone-platform=x11 "$f" 2>&1 | grep -vE "^\[[0-9]+:[0-9]+/|^\s*$|Fontconfig|libva|radv is not" || true
    local st=${PIPESTATUS[0]}
    echo "   (${SECONDS}s)"
    return $st
  else
    node "$f"
  fi
}
run_tests() {
  local fail=0 dir i=0 n
  dir=$(mktemp -d -t choopa-run.XXXXXX)
  # Plain Node tests first, one at a time: they're quick, and the share-audio one
  # mustn't overlap app starts (each app clears leftover share devices)
  for n in "${names[@]}"; do
    [ -f "tests/$n.test.js" ] || { echo "no such test: $n"; fail=1; continue; }
    grep -q "require('./harness')" "tests/$n.test.js" && continue
    run_one "$n" 0 > "$dir/$n.out" 2>&1; echo $? > "$dir/$n.status"
  done
  for n in "${names[@]}"; do
    [ -f "tests/$n.test.js" ] && grep -q "require('./harness')" "tests/$n.test.js" || continue
    i=$((i + 1))
    ( run_one "$n" "$i" > "$dir/$n.out" 2>&1; echo $? > "$dir/$n.status" ) &
  done
  wait
  for n in "${names[@]}"; do
    [ -f "$dir/$n.status" ] || continue
    echo "── $n"; cat "$dir/$n.out"
    [ "$(cat "$dir/$n.status")" = 0 ] || fail=1
  done
  rm -rf "$dir"
  return $fail
}

if [ -n "$log" ]; then # we are the inside half
  run_tests; echo $? > "$log.status"; exit 0
fi

# ---- outer half: set up the hidden screen and silent sink
if [ "${CHOOPA_TESTS_VISIBLE:-}" != 1 ] && command -v kwin_wayland >/dev/null; then
  sink=""
  if command -v pactl >/dev/null && mod=$(pactl load-module module-null-sink sink_name=choopa_tests_$$ sink_properties=device.description=Choopa-Tests 2>/dev/null); then
    sink=choopa_tests_$$
    # Anything from the tests that lands on another output goes straight back (or is muted)
    node tests/audio-guard.js "$sink" $$ & guard=$!
    # When the sink is removed, whatever still plays on it moves to the real speakers:
    # wait for the test apps to finish closing and mute stragglers first
    silence() {
      local id t
      for t in $(seq 30); do
        pactl list short sink-inputs | awk -v s="$(pactl list short sinks | awk -v n="$sink" '$2 == n {print $1}')" '$2 == s' | grep -q . || break
        sleep 0.1
      done
      id=$(pactl list short sinks | awk -v n="$sink" '$2 == n {print $1}')
      for t in $(pactl list short sink-inputs | awk -v s="$id" '$2 == s {print $1}'); do pactl set-sink-input-mute "$t" 1 2>/dev/null; done
      pactl unload-module "$mod" 2>/dev/null
      sleep 0.3; kill "$guard" 2>/dev/null
    }
    trap silence EXIT
    trap 'exit 1' INT TERM
  else
    echo "(couldn't make a silent sink; test audio may be audible)"
  fi
  log=$(mktemp -t choopa-tests.XXXXXX)
  : > "$log"
  tail -f "$log" & tailer=$!
  PULSE_SINK=$sink kwin_wayland --virtual --xwayland --no-lockscreen \
    --socket "wayland-choopa-test-$$" --width 1920 --height 1080 \
    --exit-with-session "$PWD/tests/run.sh --inside $log ${names[*]}" >/dev/null 2>&1
  sleep 0.3; kill $tailer 2>/dev/null; wait $tailer 2>/dev/null
  status=$(cat "$log.status" 2>/dev/null || echo 1)
  rm -f "$log" "$log.status"
else
  run_tests; status=$?
fi
[ "$status" = 0 ] && echo "ALL TESTS PASSED" || { echo "SOME TESTS FAILED"; exit 1; }
