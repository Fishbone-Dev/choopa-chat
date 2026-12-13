#!/usr/bin/env bash
# Run Choopa Chat's tests.
#   tests/run.sh              all tests, side by side (~1-2 min)
#   tests/run.sh call noise   just those (file names without .test.js)
#   tests/run.sh linux-audio  not in the default run: it switches your real
#                             default audio output for about a second
#
# The tests stay out of your way:
# - windows open on an invisible screen (a headless KWin with its own Xwayland),
# - their sound goes to a throwaway "Choopa-Tests" virtual sink, not your speakers,
# - test mode (CHOOPA_TEST, set by harness.js) skips notifications, the tray icon and the taskbar badge.
# CHOOPA_TESTS_VISIBLE=1 tests/run.sh   shows the windows on your screen instead (for debugging).
cd "$(dirname "$0")/.."
ELECTRON=node_modules/.bin/electron

# ---- inside the hidden session: run the tests, write to the log the outer half shows
if [ "$1" = "--inside" ]; then
  shift
  log="$1"; shift
  exec > >(cat >> "$log") 2>&1
fi

names=("$@"); [ ${#names[@]} -eq 0 ] && names=(server boot setup messaging group missed-call call noise join-reliability share-app)

# Each test runs at the same time as the others (own app, own ports); output is
# shown in order once each one is done.
run_one() {
  local n="$1" i="$2" f="tests/$1.test.js"
  if grep -q "require('./harness')" "$f"; then
    SECONDS=0
    env -u WAYLAND_DISPLAY XDG_SESSION_TYPE=x11 PULSE_SINK="${PULSE_SINK:-}" CHOOPA_TEST_PORT=$((48000 + i * 100)) \
      timeout 300 "$ELECTRON" --ozone-platform=x11 "$f" 2>&1 | grep -vE "^\[[0-9]+:[0-9]+/|^\s*$|Fontconfig|libva|radv is not" || true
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
  if command -v pactl >/dev/null && mod=$(pactl load-module module-null-sink sink_name=choopa_tests sink_properties=device.description=Choopa-Tests 2>/dev/null); then
    sink=choopa_tests
    trap 'pactl unload-module "$mod" 2>/dev/null' EXIT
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
