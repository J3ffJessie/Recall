#!/bin/bash
# Every check that needs no running shell: unit and CLI tests, then static QML
# checks. Prints nothing when all is well.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
node=/usr/bin/node
[[ -x $node ]] || node=node
status=0

shopt -s nullglob
tests=(test/*.test.mjs)
if (( ${#tests[@]} )); then
  report=$("$node" --test --test-reporter=spec "${tests[@]}" 2>&1) || { echo "$report"; status=1; }
fi

if [[ -f plugin/manifest.json ]]; then
  omarchy-plugin-validate plugin || status=1
  # Omarchy's own overlays lint clean, so any warning here is ours.
  qml=$(qmllint -I "${OMARCHY_PATH:-/usr/share/omarchy}/shell" plugin/*.qml 2>&1) || status=1
  [[ -z $qml ]] || { echo "$qml"; status=1; }
fi

for script in install.sh uninstall.sh bin/recall test/*.sh; do
  [[ -f $script ]] && { bash -n "$script" || status=1; }
done
exit $status
