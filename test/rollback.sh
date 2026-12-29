#!/bin/bash
# Live check, dev copy only: a build that cannot load must be rolled back, on a
# first install and on an upgrade. Reloads the shell's plugins several times.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
id=io.github.j3ffjessie.recall-dev
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
failures=0
check() { if "${@:2}"; then echo "ok    $1"; else echo "FAIL  $1"; failures=$((failures + 1)); fi; }
build() { omarchy-shell shell call $id status '' | jq -r '.build // empty' 2>/dev/null; }
nothing_left() {
  [[ ! -e ~/.local/lib/recall-dev && ! -e ~/.local/bin/recall-dev ]] &&
    ! compgen -G "$HOME/.config/omarchy/plugins/$id" >/dev/null && ! compgen -G "$HOME/.config/omarchy/plugins/.$id*" >/dev/null &&
    no_leftovers && ! grep -q "\"$id\"" ~/.config/omarchy/shell.json
}
no_leftovers() { ! compgen -G "$HOME/.local/*/recall-dev.*" >/dev/null && ! compgen -G "$HOME/.local/*/.recall-dev.*" >/dev/null && ! compgen -G "$HOME/.config/omarchy/plugins/.$id*" >/dev/null; }

pid=$(pgrep -x quickshell)
cp -r install.sh uninstall.sh bin helper ./*.qml ./*.js i18n manifest.json "$work"
echo 'import QtQuick; Item { NoSuchType {} }' >"$work/Capture.qml"

./uninstall.sh --dev >/dev/null
check "uninstall --dev leaves nothing" nothing_left
RECALL_TEST_SKIP_LINT=1 "$work/install.sh" --dev >"$work/log" 2>&1
check "broken first install fails because the overlay cannot load" grep -q "the overlay did not load" "$work/log"
check "broken first install leaves nothing" nothing_left

./install.sh --dev >/dev/null
check "good install works" [ $? -eq 0 ]
good=$(build)
echo "broken" >>"$work/helper/markdown.mjs.txt"
RECALL_TEST_SKIP_LINT=1 "$work/install.sh" --dev >"$work/log" 2>&1
check "broken upgrade fails because the overlay cannot load" grep -q "the overlay did not load" "$work/log"
check "previous overlay runs again" [ -n "$good" -a "$(build)" = "$good" ]
check "previous helper is back" [ ! -e ~/.local/lib/recall-dev/markdown.mjs.txt ]
check "no leftovers" no_leftovers
check "same single shell process" [ "$(pgrep -x quickshell)" = "$pid" ]
check "the bar still answers" [ "$(omarchy-shell shell ping)" = ok ]
cat "$work/log"
exit $(( failures > 0 ))
