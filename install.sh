#!/bin/bash
# Installs or upgrades recall: the helper, the command, the plugin and its two keys.
# With --dev, installs a separate copy (ID, command and database) and no key.
# Safe to run again. If anything fails, the previous install is put back.
set -euo pipefail

cd "$(dirname "$(realpath "$0")")"

name=recall
case ${1:-} in
  '') ;;
  --dev) name=recall-dev ;;
  *) echo "Usage: ./install.sh [--dev]" >&2; exit 2 ;;
esac

id=io.github.j3ffjessie.$name
lib=$HOME/.local/lib/$name
bin=$HOME/.local/bin/$name
plugins=$HOME/.config/omarchy/plugins
target=$plugins/$id
previous=$plugins/.$id.previous
shell_config=$HOME/.config/omarchy/shell.json
bindings=$HOME/.config/hypr/bindings.lua
build=$(date +%s%N)
node=/usr/bin/node
[[ -x $node ]] || node=node

say() { echo "recall: $*"; }
fail() { echo "recall: $*" >&2; exit 1; }
status() { omarchy-shell shell call "$id" status '' 2>/dev/null || true; }
listed() { omarchy-shell shell listPlugins | jq -e --arg id "$id" 'any(.[]; .id == $id)' >/dev/null; }
enabled() { omarchy-shell shell listPlugins | jq -e --arg id "$id" 'any(.[]; .id == $id and .enabled)' >/dev/null; }

# retry <tries> <seconds between> <command...>
retry() {
  local tries=$1 pause=$2 i
  shift 2
  for (( i = 0; i < tries; i++ )); do
    "$@" && return 0
    sleep "$pause"
  done
  return 1
}

running_build() { [[ $(status | jq -r '.build // empty' 2>/dev/null) == "$1" ]]; }
# The shell's file watcher reloads plugins once more shortly after a change, so
# the build must still answer after that.
settled_build() { retry 100 0.1 running_build "$1" && sleep 0.5 && retry 50 0.1 running_build "$1"; }
# 64 is SUPER, and 72 is SUPER+ALT.
n_key() { hyprctl binds -j | jq -r --argjson mask "$1" '.[] | select(.modmask == $mask and (.key | ascii_upcase) == "N") | .description'; }
n_key_is() { [[ $(n_key "$1") == "$2" ]]; }

# ---- 1. Check before touching anything

mkdir -p "$(dirname "$lib")" "$(dirname "$bin")" "$plugins"
# One install or uninstall at a time. Locking the folder itself needs no lock
# file, and the lock ends with this script.
exec {lock}<"$plugins"
flock -n "$lock" || fail "another install or uninstall is running. Try again when it is done."

[[ $(omarchy-shell shell ping 2>/dev/null) ]] || fail "omarchy-shell is not running."
"$node" -e 'require("node:sqlite")' 2>/dev/null || fail "Node with built-in SQLite is needed."
if [[ -e $bin ]] && ! grep -q "Installed by recall's install.sh" "$bin"; then
  fail "$bin belongs to something else."
fi
if [[ -e $lib ]] && ! grep -qs "^// The recall command" "$lib/cli.mjs"; then
  fail "$lib belongs to something else."
fi
if [[ -e $target/.git ]]; then
  fail "recall was added with omarchy plugin add. Remove that first: omarchy plugin remove $id"
fi
if [[ -e $target ]] && ! compgen -G "$target/*/CaptureModel.js" >/dev/null; then
  fail "$target belongs to something else."
fi
if [[ $name == recall ]]; then
  bound=$(n_key 64)
  # An existing block may have been moved to another key by hand.
  [[ -z $bound || $bound == "Recall capture" ]] || grep -qs -- "-- >>> $id " "$bindings" || fail "SUPER+N is already used for: $bound"
  bound=$(n_key 72)
  [[ -z $bound || $bound == "Recall notes" ]] || grep -qs '"Recall notes"' "$bindings" || fail "SUPER+ALT+N is already used for: $bound"
fi
for path in "$lib.previous" "$bin.previous" "$previous"; do
  [[ ! -e $path && ! -L $path ]] ||
    fail "An earlier install was interrupted. Look at $lib.previous, $bin.previous and $previous, then restore or remove them."
done

# ---- 2. Check the source

omarchy-plugin-validate .
# RECALL_TEST_SKIP_LINT lets the rollback test install QML that cannot load.
if [[ -z ${RECALL_TEST_SKIP_LINT:-} ]]; then
  lint=$(qmllint -I "$OMARCHY_PATH/shell" ./*.qml 2>&1) && [[ -z $lint ]] || fail "The overlay has errors:"$'\n'"$lint"
fi

# ---- Undo, for any failure from here on

finished=false
was_enabled=false
enabled && was_enabled=true

had_lib=false had_bin=false had_plugin=false
[[ -e $lib ]] && had_lib=true
[[ -e $bin ]] && had_bin=true
[[ -e $target ]] && had_plugin=true

# put_back <path> <its previous copy> <whether it existed before>
# Works wherever the install stopped: an old item not moved yet is left alone.
put_back() {
  if [[ -e $2 ]]; then
    rm -rf "$1"
    mv -T "$2" "$1"
  elif [[ $3 == false ]]; then
    rm -rf "$1"
  fi
}

undo() {
  [[ $finished == false ]] || return 0
  set +e
  echo "recall: install failed, putting things back." >&2
  rm -rf "${stages[@]}"
  [[ $was_enabled == true ]] || { enabled && omarchy-plugin-disable "$id" >/dev/null; }
  if [[ $keys_changed == true ]]; then
    cat "$scratch/bindings.lua" >"$bindings"
    hyprctl reload >/dev/null
  fi
  [[ -z $scratch ]] || rm -rf "$scratch"
  if [[ $swapped == true ]]; then
    put_back "$lib" "$lib.previous" "$had_lib"
    put_back "$bin" "$bin.previous" "$had_bin"
    put_back "$target" "$previous" "$had_plugin"
    omarchy-shell shell rescanPlugins >/dev/null
    if [[ $was_enabled == true ]]; then
      settled_build "$old_build" && echo "recall: the previous version is running again." >&2
    fi
  fi
}
swapped=false
keys_changed=false
stages=()
scratch=
old_build=$(status | jq -r '.build // empty' 2>/dev/null || true)
trap undo EXIT
scratch=$(mktemp -d)

# ---- 3. Helper and command, tried on a scratch database first

# Everything is staged in new private folders with unpredictable names. Each is
# beside its destination, so that moving it into place is a single rename.
# Sets `stage` to a new folder made from the template in $1.
new_stage() {
  stage=$(mktemp -d "$1")
  stages+=("$stage")
}
new_stage "$(dirname "$lib")/.$name.XXXXXXXXXX"
new_lib=$stage/lib
new_stage "$(dirname "$bin")/.$name.XXXXXXXXXX"
new_bin=$stage/bin
new_stage "$plugins/.$id.XXXXXXXXXX"
staging=$stage/plugin

cp -r helper "$new_lib"
sed "s/@NAME@/$name/" bin/recall >"$new_bin"
chmod 755 "$new_bin"
check_db=$scratch/recall.db
echo '{"v":1,"text":"install check"}' | RECALL_DB=$check_db "$node" "$new_lib/cli.mjs" add --json - >/dev/null
RECALL_DB=$check_db "$node" "$new_lib/cli.mjs" list | grep -q "install check"

# The shell caches QML by path, so each build gets a folder of its own. In the
# same folder, an upgrade would go on running the old code.
mkdir "$staging"
mkdir "$staging/$build"
cp -r ./*.qml ./*.js i18n "$staging/$build"
jq --arg id "$id" --arg name "Recall Notes${name#recall}" --arg build "$build" \
  '.id = $id | .name = $name | .barWidget.displayName = $name | .entryPoints[] |= $build + "/" + .' \
  manifest.json >"$staging/manifest.json"
omarchy-plugin-validate "$staging"

# ---- 4. Back up the shell config if enabling will change it

if [[ $name == recall && $was_enabled == false && -f $shell_config ]]; then
  cp -p "$shell_config" "$(mktemp "$shell_config.bak.$(date +%s).XXXXXX")"
fi

# ---- 5. Swap everything in

swapped=true
if [[ -e $lib ]]; then mv -T "$lib" "$lib.previous"; fi
mv -T "$new_lib" "$lib"
if [[ -e $bin ]]; then mv -T "$bin" "$bin.previous"; fi
mv -T "$new_bin" "$bin"
# The shell ignores hidden folders, and sees each move as one change.
if [[ -e $target ]]; then mv -T "$target" "$previous"; fi
mv -T "$staging" "$target"
# Now empty. Removed before waiting below, because this reloads the plugins too.
rm -rf "${stages[@]}"
omarchy-shell shell rescanPlugins >/dev/null

# ---- 6. Enable, then wait until this very build answers

retry 40 0.05 listed || fail "the shell did not find the plugin."
enabled || omarchy-plugin-enable "$id" >/dev/null
settled_build "$build" || fail "the overlay did not load. See: qs log -p \"\$OMARCHY_PATH/shell\" --tail 100"

# ---- 7. The keys

if [[ $name == recall ]] && ! { grep -q -- "-- >>> $id " "$bindings" && grep -q '"Recall notes"' "$bindings"; }; then
  cp -p "$bindings" "$(mktemp "$bindings.bak.$(date +%s).XXXXXX")"
  cp "$bindings" "$scratch/bindings.lua"
  errors=$(hyprctl configerrors)
  notes_key="o.bind(\"SUPER + ALT + N\", \"Recall notes\", \"omarchy-shell shell toggle $id notes\")"
  keys_changed=true
  if grep -q -- "-- >>> $id " "$bindings"; then
    # A block from before the notes view. Keep any change made to its other key.
    awk -v end="-- <<< $id <<<" -v key="$notes_key" '$0 == end { print key } { print }' "$scratch/bindings.lua" >"$bindings"
  else
    # uninstall.sh removes exactly these bytes, including the first newline.
    printf '\n-- >>> %s (managed by recall/install.sh) >>>\no.bind("SUPER + N", "Recall capture", "omarchy-shell shell toggle %s")\n%s\n-- <<< %s <<<\n' "$id" "$id" "$notes_key" "$id" >>"$bindings"
  fi
  hyprctl reload >/dev/null
  if ! retry 50 0.1 n_key_is 72 "Recall notes" || [[ $(hyprctl configerrors) != "$errors" ]]; then
    fail "Hyprland did not accept the key bindings."
  fi
fi

finished=true
rm -rf "$scratch" "$lib.previous" "$bin.previous" "$previous"
if [[ $name == recall ]]; then
  say "installed. SUPER+N captures, SUPER+ALT+N shows your notes. Or run: recall help"
else
  say "dev copy installed. Open it with: omarchy-shell shell summon $id"
fi
