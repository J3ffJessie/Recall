# Recall Notes

Capture work fixes, study notes, links and follow-ups from anywhere on the desktop, and find them again later.

![The Recall capture form](preview.png)

## Install

```
omarchy plugin add https://github.com/J3ffJessie/Recall.git --enable
```

Needs Node 24 or later with built-in SQLite (Omarchy's own `nodejs` package works). This puts a notebook icon on the right of the bar: click it for a new note, or right-click it for your saved notes. To open it with the keyboard, click **Set up keys** in the form. See [Installation details](#installation-details) for the `recall` command and the other way to install.

## Remove

```
omarchy plugin remove io.github.j3ffjessie.recall
```

Your notes are kept in `~/.local/share/recall/`. If you installed with `./install.sh`, run `./uninstall.sh` instead.

## Description

Recall is a personal notebook for the small things worth keeping: the fix that took an hour to find, something you just learned, a page to read, a task to come back to. Press a key, or say "open recall", and a form opens over whatever you are doing. Type or dictate the note, press Enter, and it closes again.

It has three parts:

- **An overlay** for the [Omarchy](https://omarchy.org) shell, to capture, search, edit and delete notes by keyboard, mouse or voice.
- **A bar icon**, to open the overlay with the mouse.
- **The `recall` command**, to do the same from a terminal or a script, and to export notes as Markdown.

They all use one SQLite database on this machine. There is no account and no sync, and recall itself never uses the network.

Current version: 0.1.0, an early version for local use and testing.

### What a note holds

| Field | |
|---|---|
| Type | `til` (today I learned, the default), `fix`, `read` or `task` |
| Text | required, up to 100,000 characters |
| Tags | optional, stored in lowercase, separated by spaces or commas |
| Source | optional, one line such as a link |
| Shareable | off by default. It only marks the note, so you can filter by it: nothing is sent anywhere |

## Capture

Press **SUPER+N**, or click the bar icon.

| Key | Action |
|---|---|
| Enter | save |
| Shift+Enter | new line |
| Tab, Shift+Tab | move between text, tags, source and shareable |
| Space | turn shareable on or off, when it has focus |
| Ctrl+1 to 4 | TIL, Fix, Read, Task |
| Ctrl+L | show your saved notes |
| Ctrl+K | set up the keys that open recall |
| Esc, a click outside, SUPER+N | close and keep the draft |

If a save fails, the overlay stays open, or comes back, with your text.

## Saved notes

Press **SUPER+ALT+N**, right-click the bar icon, or press Ctrl+L in the form. The newest notes come first.

| Key | Action |
|---|---|
| type | search text, tags, sources and types |
| Up, Down, Page Up, Page Down | choose a note |
| Enter, or a click | edit it: Enter saves, Esc goes back to the list |
| Ctrl+D | delete it, after a second Ctrl+D |
| Ctrl+N | start a new note |
| Ctrl+K | set up the keys that open recall |
| Esc, a click outside, SUPER+ALT+N | close |

The list holds up to 8 MB of notes, which is many thousands. Past that it shows the newest ones and says so: use `recall search` for the rest.

Leaving an edit without saving keeps the changes in memory. The list marks that note, and opening it again brings them back. To drop them, undo them with Ctrl+Z before leaving. A new note you had started waits while you edit others.

If a note was changed or deleted somewhere else while you edited it, such as in a terminal, your edit does not replace that. The overlay says so, and Enter then saves your version as a new note.

## Keys that open recall

Click **Set up keys** in the overlay, press Ctrl+K there, or middle-click the bar icon. It shows which keys open recall now, and its button opens `~/.config/hypr/bindings.lua` in your editor, like Setup > Keyboard > Keybindings in the Omarchy menu.

For keys that are not set up, it suggests lines with keys that nothing else uses, and copies them for you to paste at the end of the file. Recall never changes the file itself here. It knows its keys by their descriptions, "Recall capture" and "Recall notes", so keep those if you change a key.

## Bar icon

Move the icon like any other widget, for example with `omarchy bar move io.github.j3ffjessie.recall --section left`.

To hide it, turn off "Show bar icon" in its settings, or run:

```
omarchy bar set io.github.j3ffjessie.recall showBarIcon false --json
```

Do not take it off the bar instead: Omarchy then disables the whole plugin, so the keys and voice stop working too.

## Voice

Say **"open recall"**, or "open recall fix" to pick the type too. While the overlay is open, what you dictate goes into the current box, and phrases that start with "recall" are commands:

| Say | Does |
|---|---|
| "recall TIL", "recall fix", "recall read", "recall task" | picks the type |
| "recall tags DNS and network" | adds tags |
| "recall source example dot com slash docs" | sets the source, if it is a web address |
| "recall text", "recall tags", "recall source" | moves to that box |
| "recall shareable", "recall private" | turns shareable on or off |
| "recall clear" | empties the current box |
| "recall save", "recall close" | saves, or closes and keeps the draft |

The bottom line shows the command it heard. A phrase that is not exactly a command is kept as text, so a misheard command shows up in the box. For a source that is not a web address, say "recall source", pause, then say it. Ctrl+Z undoes changes in the box that has the cursor. Words said while an entry is being saved start the next one.

For saved notes, say **"open recall notes"**, or "recall notes" while the overlay is open. Then say what to search for, or:

| Say | Does |
|---|---|
| "recall next", "recall previous" | moves through the list |
| "recall open" | edits the chosen note |
| "recall fix", "recall tags dns" | searches for that type or tag |
| "recall clear" | empties the search box |
| "recall new note" | starts a new note |

Deleting always takes the keyboard.

Commands work with any dictation tool that types or pastes into the overlay. Opening by voice needs the tool to run its text through `recall voice`, which prints whatever is not for recall. It runs on this machine only, but the dictation tool may not.

**Voxtype**, in `~/.config/voxtype/config.toml`, then restart it:

```toml
[output.post_process]
command = "$HOME/.local/bin/recall voice"
timeout_ms = 5000
fallback_on_empty = false
```

**Hex**, in `~/.config/hex/hex.config.ts`, with `run = promisify(execFile)`. Select it as the first step in Hex's Output pane and approve it there. Hex asks again after every edit of that file.

```ts
"recall": {
  name: "Recall",
  timeout: 5000,
  transform: async (text) => {
    try {
      return (await run("/home/you/.local/bin/recall", ["voice"], { input: text, timeout: 4500 })).stdout
    } catch {
      return text
    }
  },
},
```

Any step after it must accept empty text. `uninstall.sh` leaves these hooks alone: remove them yourself. Until you do, dictation still works, because both tools fall back to the original text.

## Command

```
recall list --type fix --since 2026-12-01
recall search 0x80070005
recall export --tag dns --out dns.md
recall edit 1a2b
recall rm 1a2b
echo "from a script" | recall add - --type til --tag shell
```

| Command | Does |
|---|---|
| `recall add [text\|-]` | saves a note, with `--type`, `--tag`, `--source` and `--shareable`. `-` reads standard input |
| `recall list` | lists notes, newest first |
| `recall search <words...>` | lists the notes that match |
| `recall export [id...]` | prints Markdown, oldest first, or writes it to `--out FILE`. `--force` replaces an existing file |
| `recall edit <id>` | opens a note in `$VISUAL`, `$EDITOR` or `nvim` |
| `recall rm <id>` | deletes a note after asking, or at once with `--yes` |
| `recall voice` | the filter for dictation tools, described above |
| `recall help` | shows the usage |

`list`, `search` and `export` accept `--type`, `--tag`, `--since YYYY-MM-DD` and `--shareable`. `list` and `search` also accept `--json` and `--limit`, and show 50 notes unless you use either. With `--json`, `--max-bytes N` limits the size of the output: it prints `{"notes": [...], "more": true}`, with the newest notes that fit and whether any were left out. An ID can be shortened to its first 4 or more characters.

Search matches parts of words in the text, tags and source, and every word must match.

## Installation details

Recall can be installed in two ways. Use one or the other, not both.

### As an Omarchy plugin

```
omarchy plugin add https://github.com/J3ffJessie/Recall.git --enable
```

This installs the overlay and the bar icon, with their helper, inside `~/.config/omarchy/plugins/io.github.j3ffjessie.recall/`, and adds the icon to the bar. Add the keys with **Set up keys** in the overlay, or yourself in `~/.config/hypr/bindings.lua`:

```lua
o.bind("SUPER + N", "Recall capture", "omarchy-shell shell toggle io.github.j3ffjessie.recall")
o.bind("SUPER + ALT + N", "Recall notes", "omarchy-shell shell toggle io.github.j3ffjessie.recall notes")
```

For the `recall` command and voice, link the command:

```
ln -s ~/.config/omarchy/plugins/io.github.j3ffjessie.recall/bin/recall ~/.local/bin/recall
```

Update it with `omarchy plugin update io.github.j3ffjessie.recall`. The shell can keep running the old overlay from its cache: if so, run `omarchy restart shell`.

To remove it, run `omarchy plugin remove io.github.j3ffjessie.recall`, then delete the keys and the link. Your entries stay in `~/.local/share/recall/`.

### With the installer

The installer also adds the command and the keys, and puts the previous version back if a new one does not load. Run it from a clone of this repository:

```
./install.sh            # install or upgrade
./uninstall.sh          # remove, and keep your entries
./uninstall.sh --purge  # also delete your entries, after asking
```

### Requirements

Built and tested on Omarchy 4.6.3 (Qt 6.12). Needs a running Omarchy shell, and Node 24 or later with built-in SQLite (Omarchy's own `nodejs` package works). There are no npm packages to install.

The installer puts things here:

| Installed | Where |
|---|---|
| The command | `~/.local/bin/recall` |
| Its helper | `~/.local/lib/recall/` |
| The overlay and bar icon | `~/.config/omarchy/plugins/io.github.j3ffjessie.recall/` |
| SUPER+N and SUPER+ALT+N | a marked block in `~/.config/hypr/bindings.lua`, which is backed up first |

If something else already uses either key, the installer stops before changing anything.

Installing reloads the shell's plugins, which closes open panels and loses unsaved drafts. If the new version does not load, the previous one is put back.

## Your data

Entries live in `~/.local/share/recall/recall.db`, a SQLite database that other programs can read. `RECALL_DB` points the command at another file. See `helper/migrations/` for the schema.

- **Do not sync the database** with Dropbox or similar, which can corrupt it while in use. Sync a `recall export` instead.
- **Drafts are only in memory.** Restarting the shell or changing any plugin loses an unsaved one.
- **Pasted text is plain text.** The overlay turns non-breaking spaces into spaces and other line endings into newlines. `recall add -` keeps text exactly.
- **`recall edit` needs an editor that waits** until you close the file. With one that returns at once, it reports "No changes" and your edit is lost.
- **`recall edit` never overwrites a newer change.** If the note was changed or deleted while your editor was open, nothing is saved, and it tells you where your edit is kept.
- **To remove a secret, use `recall rm`, not `recall edit`.** Your editor may keep its own history of the old text. Neither command can reach filesystem snapshots, backups or earlier exports.

## Check by hand

Simulated key presses cannot test these:

- SUPER+N and SUPER+ALT+N on each monitor
- "open recall" and a few commands through each dictation tool
- Enter confirming a word in an input method, instead of saving
- closing the overlay from a TTY, as described below

## Develop

| Path | Holds |
|---|---|
| the root | the overlay, where Omarchy looks for it: `manifest.json`, `Capture.qml` (form, voice, saving), `NotesView.qml` (saved notes), `KeysView.qml` (the key setup), `BarWidget.qml` (the bar icon), `CaptureModel.js` (logic without QML), `i18n/` (its text) |
| `helper/` | the command: `cli.mjs`, `store.mjs` (database), `markdown.mjs` (export and edit format), `migrations/` |
| `bin/recall` | the launcher that `install.sh` fills in |
| `test/` | unit, command, installer and live tests |

```
npm test                  # all tests that need no running shell (runs test/check.sh)
./install.sh --dev        # a separate copy: io.github.j3ffjessie.recall-dev, recall-dev, its own database, no key
test/rollback.sh          # broken builds are rolled back (dev copy, reloads plugins)
test/live.sh              # the overlay with real key presses (hands off for a minute, needs wtype)
./uninstall.sh --dev
```

The overlay reads and changes notes only through the command: `recall add --json -` to save, `recall list --json --max-bytes` to list and `recall rm` to delete. All SQL is in `helper/store.mjs`.

- The shell caches QML by path, so `install.sh` puts each build in its own folder.
- Never start a second Quickshell to test.
- If the overlay ever holds the keyboard, switch to a TTY and run `omarchy-shell shell hide io.github.j3ffjessie.recall`, or `omarchy plugin disable io.github.j3ffjessie.recall`.

## License

[MIT](LICENSE)
