#!/bin/bash
# Removes recall and keeps your entries, unless --purge is given.
# With --dev, removes the dev copy and its database, and nothing else.
set -euo pipefail

name=recall
purge=false
for argument in "$@"; do
  case $argument in
    --dev) name=recall-dev purge=true ;;
    --purge) purge=true ;;
    *) echo "Usage: ./uninstall.sh [--dev | --purge]" >&2; exit 2 ;;
  esac
done

id=io.github.j3ffjessie.$name
lib=$HOME/.local/lib/$name
bin=$HOME/.local/bin/$name
plugins=$HOME/.config/omarchy/plugins
data=${XDG_DATA_HOME:-$HOME/.local/share}/$name
bindings=$HOME/.config/hypr/bindings.lua

if [[ $purge == true && $name == recall && -d $data ]]; then
  count=$(sqlite3 "$data/recall.db" 'SELECT count(*) FROM entries' 2>/dev/null || echo "all")
  read -rp "Permanently delete $count entries in $data? [y/N] " answer || answer=
  [[ $answer == [yY]* ]] || { echo "Nothing was removed."; exit 1; }
fi

# Never at the same time as install.sh, which takes the same lock.
if [[ -d $plugins ]]; then
  exec {lock}<"$plugins"
  flock -n "$lock" || { echo "recall: another install or uninstall is running. Try again when it is done." >&2; exit 1; }
fi

if grep -q -- "-- >>> $id " "$bindings" 2>/dev/null; then
  cleaned=$(mktemp)
  # The newline install.sh added before the block goes too, unless the file was
  # edited since and it now separates two other lines.
  ID=$id perl -0pe '
    my $block = qr/-- >>> \Q$ENV{ID}\E .*?\n-- <<< \Q$ENV{ID}\E <<<\n/s;
    s/\n$block\z// or s/(?<=\n)\n$block// or s/$block//' "$bindings" >"$cleaned"
  # Writing in place keeps the file's mode and any link to it.
  cat "$cleaned" >"$bindings"
  rm "$cleaned"
  hyprctl reload >/dev/null || true
fi

# Only remove what install.sh made.
if compgen -G "$plugins/$id/*/CaptureModel.js" >/dev/null; then
  removed=$(omarchy-plugin-remove "$id" --yes)
  echo "$removed"
  backup=$(sed -n 's/.*Backup at: //p' <<<"$removed")
  # Only the dev copy's backup is disposable without asking.
  if [[ $name == recall-dev && $backup == "$plugins/.$id.bak."* ]]; then rm -rf "$backup"; fi
fi
if grep -qs "^// The recall command" "$lib/cli.mjs"; then rm -rf "$lib"; fi
if grep -qs "Installed by recall's install.sh" "$bin"; then rm -f "$bin"; fi

if [[ $purge == true ]]; then
  rm -rf "$data"
elif [[ -d $data ]]; then
  echo "Your entries are kept in $data"
fi
