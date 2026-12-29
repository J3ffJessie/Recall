#!/bin/bash
# Live check of the dev overlay with real key presses, in about a minute.
# Do not touch the keyboard or mouse while it runs. Needs wtype.
#   test/live.sh [folder for screenshots]
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
id=io.github.j3ffjessie.recall-dev
bin=$HOME/.local/bin/recall-dev
shots=${1:-}
# The launcher honors this, and the test deletes every entry it finds.
unset RECALL_DB
[[ -x $bin ]] || { echo "Run ./install.sh --dev first."; exit 1; }
real=$(mktemp)
cp -p "$bin" "$real"
trap 'cp -p "$real" "$bin"; rm -f "$real"; omarchy-shell -q shell hide $id' EXIT
failures=0

check() { if [[ $2 == "$3" ]]; then echo "ok    $1"; else echo "FAIL  $1: got <$2>, wanted <$3>"; failures=$((failures + 1)); fi; }
status() { omarchy-shell shell call $id status '' | jq -r ".$1"; }
rows() { "$real" list --json | jq "${1:-length}"; }
wait_for() { # <field> <value> <tenths of a second>
  local i
  for (( i = 0; i < $3; i++ )); do [[ $(status "$1") == "$2" ]] && return 0; sleep 0.1; done
  return 1
}
voice() { printf '%s' "$1" | env -i HOME="$HOME" PATH=/usr/bin "$real" voice; }
# Types only while the overlay holds the keyboard, never into another window.
press() { [[ $(status opened) == true ]] || { echo "STOP  the overlay is not open"; exit 1; }; wtype "$@"; sleep 0.15; }
summon() { omarchy-shell shell summon $id >/dev/null; wait_for opened true 20; sleep 0.4; }
stub() { printf '#!/bin/sh\n%s\n' "$1" >"$bin.stub"; chmod 755 "$bin.stub"; mv "$bin.stub" "$bin"; }
shot() {
  [[ -n $shots ]] || return 0
  local monitor
  monitor=$(hyprctl layers -j | jq -r 'to_entries[] | select([.value.levels[][] | .namespace] | index("recall-capture")) | .key')
  grim -o "$monitor" - | magick - -gravity center -crop 720x560+0+0 +repage "$shots/$1.png"
}

pid=$(pgrep -x quickshell)
for old in $("$real" list --json | jq -r '.[].id'); do "$real" rm "$old" --yes >/dev/null; done

# Every field by keyboard, with awkward text
summon
focused=$(hyprctl monitors -j | jq -r '.[] | select(.focused).name')
shown=$(hyprctl layers -j | jq -r 'to_entries[] | select([.value.levels[][] | .namespace] | index("recall-capture")) | .key')
check "opens on the focused monitor" "$shown" "$focused"
press 'line "one" 🧠 $(id)'
press -M shift -k Return -m shift
press '<img src=x>'
press -k Tab; press 'DNS #net'
press -k Tab; press 'https://x.test'
press -k Tab; press -k space
press -M ctrl -k 2 -m ctrl
shot filled
press -k Return
wait_for opened false 20
check "saves every field" "$(rows '.[0] | [.type, .text, .tags, .source, .shareable] | tostring | fromjson' | jq -c .)" \
  "$(jq -nc '["fix", "line \"one\" 🧠 $(id)\n<img src=x>", ["dns", "net"], "https://x.test", true]')"

# Esc keeps the draft; the form is empty after a save
summon; press -k Return
check "empty text is not saved" "$(status opened) $(rows)" "true 1"
press -k space; press -k Return
check "blank text is not saved" "$(status opened) $(rows)" "true 1"
press -k BackSpace; press 'draft'; press -k Escape
check "Esc closes without saving" "$(status opened) $(rows)" "false 1"
summon; press -k Return; wait_for opened false 20
check "the draft survived, with defaults" "$(rows '.[0] | "\(.type) \(.text) \(.tags) \(.source) \(.shareable)"')" '"til draft [] null false"'

# Failures keep the text and show an error
summon; press 'kept'
stub 'exit 1'; press -k Return; wait_for phase editing 70
check "exit 1 shows an error" "$(status opened) $(status error)" "true The recall command failed. Your text is still here."
shot error
stub 'echo garbage'; press -k Return; wait_for phase editing 70
check "garbage shows an error" "$(status opened) $(status error)" "true The recall command failed. Your text is still here."
rm "$bin"; press -k Return; wait_for phase editing 70
check "a missing command shows an error" "$(status opened) $(status error)" "true The recall command could not start. Reinstall recall, then try again."

# Saves, then never exits and ignores SIGTERM. Closed by the shell mid-save.
stub "\"$real\" \"\$@\"; trap '' TERM; while :; do sleep 1; done"
press -k Return; press -k Return
omarchy-shell shell hide $id >/dev/null
check "the shell can close it during a save" "$(status opened)" false
wait_for opened true 70
check "a hung save reopens with an error" "$(status opened) $(status phase) $(status error)" "true editing Saving took too long. Your text is still here. Press Enter to try again."
cp -p "$real" "$bin"
sleep 0.4; press ' and edited'; press -k Return; wait_for opened false 20
check "timeout, edit, retry leaves one row" "$(rows 'map(select(.text | startswith("kept"))) | map(.text) | tostring')" '"[\"kept and edited\"]"'

# Double Enter while the helper is slow, so the second one cannot leave the overlay
before=$(rows)
stub "sleep 1; exec \"$real\" \"\$@\""
summon; press 'twice'; wtype -k Return -k Return; wait_for opened false 40
check "double Enter saves once" "$(rows)" $((before + 1))
cp -p "$real" "$bin"

# By voice through the hook, with the bare environment a dictation tool gives
check "open recall opens it and prints nothing" "$(voice 'Open recall.')|$(status opened)" "|true"
sleep 0.4
for phrase in 'The router needs a static lease.' 'It worked.' 'Recall, fix.' 'recall tags DNS and Network.' 'Recall source example dot com slash docs' 'recall shareable'; do
  check "takes: $phrase" "$(voice "$phrase")" ""
done
shot voice
voice 'Recall save.'; wait_for opened false 20
check "voice fills every field" "$(rows '.[0] | [.type, .text, .tags, .source, .shareable]' | jq -c .)" \
  '["fix","The router needs a static lease. It worked.",["dns","network"],"https://example.com/docs",true]'
check "passes text through when closed" "$(voice 'Recall save.')" "Recall save."
voice 'open recall task'; sleep 0.4; voice 'recall tags'; voice 'home and garden'; voice 'recall text'; voice 'buy seeds'; voice 'recall close'
check "recall close keeps the draft" "$(status opened)" false
voice 'open recall'; sleep 0.4; voice 'recall save'; wait_for opened false 20
check "fields can be dictated one by one" "$(rows '.[0] | [.type, .text, .tags]' | jq -c .)" '["task","buy seeds",["garden","home"]]'

# Words said during a slow save go into the next draft
stub "sleep 2; exec \"$real\" \"\$@\""
voice 'open recall'; sleep 0.4; voice 'First entry.'; voice 'recall save'; voice 'recall save'; voice 'Second entry.'
wait_for phase editing 40
check "stays open for words said during a save" "$(status opened) $(rows '.[0].text')" 'true "First entry."'
cp -p "$real" "$bin"
voice 'recall save'; wait_for opened false 20
check "those words are all there" "$(rows '.[0].text')" '"Second entry."'
voice 'open recall'; sleep 0.4; voice 'Oops.'; voice 'recall clear'; voice 'Third entry.'; voice 'Recall source control was down.'; voice 'recall save'; wait_for opened false 20
check "a sentence starting with recall source is text" "$(rows '.[0] | [.text, .source]' | jq -c .)" '["Third entry. Recall source control was down.",null]'

# The notes view, by voice
add() { "$real" add "$@" >/dev/null; }
add 'zebra one' --type fix --tag stripes --source https://one.test; add 'zebra two'
voice 'open recall'; sleep 0.4; voice 'Half a thought.'; voice 'recall notes'; sleep 0.5
check "the notes view lists every note" "$(status view) $(status shown)" "notes $(rows)"
shot notes
voice 'Zebra.'; check "speaking searches" "$(status shown)" 2
voice 'recall next'; voice 'recall open'; sleep 0.4
check "recall open edits the chosen note" "$(status view) $(status editing)" "capture $(rows 'map(select(.text == "zebra one"))[0].id' | tr -d '"')"
shot edit
voice 'And more.'; voice 'recall task'; voice 'recall save'; wait_for view notes 20
check "the edit changes that note only" "$(rows 'map(select(.text | startswith("zebra"))) | map([.type, .text, .tags, .source])' | jq -c .)" \
  '[["til","zebra two",[],null],["task","zebra one And more.",["stripes"],"https://one.test"]]'
check "saving goes back to the same search" "$(status shown)" 2
voice 'recall open'; sleep 0.4; voice 'Unsaved.'; voice 'recall notes'; sleep 0.4; shot unsaved
voice 'recall open'; sleep 0.4; voice 'recall save'; wait_for view notes 20
check "an unsaved edit is kept until it is saved" "$(rows 'map(select(.text == "zebra one And more. Unsaved.")) | length')" 1
# Changed elsewhere during an edit: neither version is lost
voice 'recall open'; sleep 0.4; voice 'Mine.'
jq -nc --arg id "$(status editing)" '{v: 1, id: $id, text: "theirs"}' | "$real" add --json - >/dev/null
voice 'recall save'; wait_for phase editing 20; sleep 0.3
check "an edit never replaces a newer change" "$(status view) $(status error | cut -c1-39) $(rows 'map(select(.text | endswith("Mine."))) | length')" "capture This note was changed somewhere else 0"
voice 'recall save'; wait_for view notes 20
check "saving again keeps both" "$(rows 'map(select(.text == "theirs" or (.text | endswith("Mine.")))) | length')" 2
"$real" rm "$(rows 'map(select(.text == "theirs"))[0].id' | tr -d '"')" --yes >/dev/null
voice 'recall new note'; voice 'recall save'; wait_for opened false 20
check "the new note waited while others were edited" "$(rows '.[0].text')" '"Half a thought."'
check "open recall notes" "$(voice 'Open recall notes.')|$(status view)" "|notes"
omarchy-shell -q shell hide $id

# The notes view, by keyboard
notes() { omarchy-shell shell summon $id notes >/dev/null; wait_for opened true 20; sleep 0.5; }
if [[ -z ${NO_KEYS:-} ]]; then
  notes; press 'zebra'; press -k Down; press -k Return; sleep 0.4
  press ' by key'; press -k Return; wait_for view notes 20
  check "editing by keyboard" "$(rows 'map(select(.text | endswith("by key"))) | length')" 1
  press -k Return; sleep 0.4; press ' dropped'; press -M ctrl -k z -m ctrl; press -M ctrl -k z -m ctrl; press -M ctrl -k z -m ctrl
  check "undo never leaves the note" "$(status view)" capture
  press -k Escape; sleep 0.4
  check "Esc goes back to the list" "$(status opened) $(status view)" "true notes"
  before=$(rows)
  press -M ctrl -k d -m ctrl; shot confirm; press -k Escape; sleep 0.3
  check "Esc keeps the note" "$(status opened) $(rows)" "true $before"
  press -M ctrl -k d -m ctrl; press -k Down; press -M ctrl -k d -m ctrl; sleep 0.3
  check "another key cancels the question" "$(rows)" "$before"
  press -M ctrl -k d -m ctrl; sleep 0.5
  check "Ctrl+D twice deletes one note" "$(rows) $(status shown)" "$((before - 1)) 1"
  press -M ctrl -k n -m ctrl; sleep 0.4; check "Ctrl+N starts a new note" "$(status view) $(status editing)" "capture "
  press -M ctrl -k l -m ctrl; sleep 0.4; check "Ctrl+L shows the list" "$(status view)" notes
  press -k Escape; check "Esc closes the list" "$(status opened)" false
fi

# By voice from a tool that types into the field
summon; press 'Typed note.'; sleep 0.6; press 'Recall, read.'; sleep 0.6
press 'recall tags one two' -k Return; sleep 0.6
check "a command with Enter does not save" "$(status opened)" true
press 'recall save'; wait_for opened false 20
check "typed commands work and leave the text alone" "$(rows '.[0] | [.type, .text, .tags]' | jq -c .)" '["read","Typed note.",["one","two"]]'
summon; press -d 60 'recall fix'; sleep 0.6; press -k Return; wait_for opened false 20
check "typing at a human speed is never a command" "$(rows '.[0] | [.type, .text]' | jq -c .)" '["til","recall fix"]'

summon; press 'recall fix'; sleep 0.6; press -M ctrl -k z -m ctrl; sleep 0.6; press -k Return; wait_for opened false 20
check "undo brings the words back as text" "$(rows '.[0] | [.type, .text]' | jq -c .)" '["fix","recall fix"]'
summon; press 'recall save'; press -k Escape; sleep 0.6
check "Esc cancels a command that has not run" "$(status opened) $(status phase)" "false editing"
summon; press -M ctrl -k a -m ctrl; press -k BackSpace; press -k Escape

# Long text scrolls to the cursor
summon
for line in $(seq 30); do printf 'line %s\n' "$line"; done | while IFS= read -r line; do wtype "$line" -M shift -k Return -m shift; done
press 'the end'; shot long; press -k Return; wait_for opened false 20

# Speed, as logged by the dev overlay
before=$(rows)
for n in $(seq 10); do summon; press "speed $n"; press -k Return; wait_for opened false 20; done
check "ten quick saves" "$(rows)" $((before + 10))
times=$(qs log -p "$OMARCHY_PATH/shell" --tail 200 | sed -n 's/.*recall-dev: saved in \([0-9]*\) ms.*/\1/p' | tail -10 | sort -n)
median=$(sed -n 5p <<<"$times")
echo "      save times in ms: $(tr '\n' ' ' <<<"$times")"
check "median save is under 300 ms" "$(( ${median:-999} < 300 ))" 1

check "same single shell process" "$(pgrep -x quickshell)" "$pid"
exit $(( failures > 0 ))
