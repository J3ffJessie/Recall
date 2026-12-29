import QtQuick
import QtQuick.Controls as Controls
import Quickshell
import Quickshell.Io
import Quickshell.Wayland
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "CaptureModel.js" as Model

// The overlay: a form for a new or saved note, and the list of saved notes. It
// owns the drafts and the save states; the recall command owns validation and
// storage.
Item {
  id: root

  // Set by the shell when it loads the plugin.
  property var shell: null
  property var manifest: null

  property bool opened: false
  property string phase: "editing"
  property string errorText: ""

  // "capture" is the form, "notes" is the list, and "keys" is the key setup.
  property string view: "capture"
  // The view that the key setup goes back to.
  property string keysFrom: "capture"
  // Set while the form holds a saved note. The new note waits in newDraft.
  property string editingId: ""
  property var savedDraft: null
  property var newDraft: null
  // What a save may replace: the note as it was opened, and what was already
  // sent, because a save that timed out may still have worked.
  property var expected: []
  // Set once the note turned out to be changed or deleted elsewhere. The edit
  // is then saved as a new note with this ID, so neither version is lost.
  property string copyId: ""
  // Edits left without saving, by note ID: { draft, expected, copyId }.
  property var unsaved: ({})

  // A draft keeps its ID until it is saved, so retries never add a second entry.
  property string draftId: Model.newId()
  property string type: Model.TYPES[0]
  property bool shareable: false

  readonly property string pluginId: manifest ? String(manifest.id) : ""
  readonly property string folder: decodeURIComponent(Qt.resolvedUrl(".").toString().replace(/^file:\/\//, "").replace(/\/$/, ""))
  // `omarchy plugin add` clones the whole repository into a folder named after
  // the plugin, so the command is beside this file. install.sh puts the overlay
  // in a build folder instead, and the command in ~/.local/bin: io.github.j3ffjessie.recall
  // runs "recall", and io.github.j3ffjessie.recall-dev runs "recall-dev".
  readonly property string launcher: folder.split("/").pop() === pluginId
    ? folder + "/bin/recall"
    : Quickshell.env("HOME") + "/.local/bin/" + pluginId.split(".").pop()
  readonly property bool busy: phase !== "editing"
  readonly property var fields: [textInput, tagsInput, sourceInput, shareableInput]
  readonly property var textFields: [textInput, tagsInput, sourceInput, notes.filterInput]
  property double submittedAt: 0

  // Text arriving in one field without a pause, which may be a spoken command.
  property var burst: null
  property string heardText: ""
  // Phrases that arrived during a save.
  property var queue: []

  readonly property color foreground: Commons.Color.menu.text
  readonly property string fontFamily: Style.font.menuFamily

  // ---- called by the shell

  // The payload is "notes" for the list, "keys" for the key setup, "resume" for
  // whatever was open, and anything else for a new note. Never resets a draft or a save in progress.
  function open(payload) {
    root.opened = true
    root.heardText = ""
    if (!root.busy && payload === "notes") root.showNotes()
    else if (!root.busy && payload === "keys") root.showKeys()
    else if (!root.busy && payload !== "resume") root.showCapture()
    root.focusView()
  }

  function focusView() {
    Qt.callLater(function() { (root.view === "keys" ? keys : root.view === "notes" ? notes.filterInput : textInput).forceActiveFocus() })
  }

  function close() {
    root.endBurst()
    root.opened = false
  }

  // The installer polls this to learn when the new build is running. The build
  // is the folder this file was loaded from, because the shell can keep running
  // cached code after the manifest on disk has changed.
  function status(argument) {
    return JSON.stringify({ build: root.folder.split("/").pop(), opened: root.opened, phase: root.phase, error: root.errorText,
      view: root.view, editing: root.editingId, shown: notes.shown.length })
  }

  // ---- drafts and views

  function readDraft() {
    return { type: root.type, text: textInput.text, tags: tagsInput.text, source: sourceInput.text, shareable: root.shareable }
  }

  // Assigning the text also clears its undo history, so Ctrl+Z can never bring
  // one note's text into another.
  function loadDraft(draft) {
    root.type = draft.type
    root.shareable = draft.shareable
    textInput.text = draft.text
    tagsInput.text = draft.tags
    sourceInput.text = draft.source
    for (var i = 0; i < 3; i++) root.fields[i].cursorPosition = root.fields[i].length
    root.endBurst()
  }

  function setUnsaved(id, edit) {
    var next = Object.assign({}, root.unsaved)
    if (edit) next[id] = edit
    else delete next[id]
    root.unsaved = next
  }

  function editChanged() {
    return Model.message("", root.readDraft()) !== Model.message("", root.savedDraft)
  }

  function editNote(note) {
    root.newDraft = root.readDraft()
    root.editingId = note.id
    root.loadDraft(Model.noteDraft(note))
    // Read back, because a text box normalizes some characters.
    root.savedDraft = root.readDraft()
    var edit = root.unsaved[note.id]
    if (edit) root.loadDraft(edit.draft)
    root.expected = edit ? edit.expected : [Model.noteContent(note)]
    root.copyId = edit ? edit.copyId : ""
    root.errorText = root.copyId ? strings.t("error.CONFLICT") : ""
    root.heardText = ""
    root.view = "capture"
    root.focusView()
  }

  // Puts the new note back in the form.
  function leaveEdit(keepChanges) {
    if (!root.editingId) return
    root.setUnsaved(root.editingId, keepChanges && root.editChanged()
      ? { draft: root.readDraft(), expected: root.expected, copyId: root.copyId } : null)
    root.editingId = ""
    root.expected = []
    root.copyId = ""
    root.loadDraft(root.newDraft)
  }

  function showCapture() {
    root.leaveEdit(true)
    root.errorText = ""
    root.view = "capture"
    root.focusView()
  }

  function showNotes() {
    if (!root.editingId && root.view !== "notes") notes.reset()
    root.leaveEdit(true)
    root.errorText = ""
    root.view = "notes"
    root.endBurst()
    notes.errorText = ""
    notes.refresh()
    root.focusView()
  }

  function showKeys() {
    if (root.busy) return
    if (root.view !== "keys") root.keysFrom = root.view
    root.endBurst()
    root.errorText = ""
    root.heardText = ""
    root.view = "keys"
    keys.refresh()
    root.focusView()
  }

  // Unlike showCapture and showNotes, leaves the draft and the list as they were.
  function leaveKeys() {
    if (root.view !== "keys") return
    root.view = root.keysFrom
    root.focusView()
  }

  // ---- voice

  // `recall voice` hands over what was said while the overlay is open.
  function hear(text) {
    if (!root.opened) return "closed"
    if (root.busy) {
      root.queue.push(String(text))
      return "ok"
    }
    root.leaveKeys()
    root.settleBurst()
    root.applyPhrase(text)
    return "ok"
  }

  function applyPhrase(text) {
    var command = Model.parseVoice(text, root.view)
    if (command) root.runVoice(command)
    else root.insertSpoken(String(text).trim())
  }

  // Applies what was said during a save, except a second save or close.
  // Commands alone were meant for the entry that has just been saved.
  function applyQueue(saved) {
    var phrases = root.queue
    root.queue = []
    if (saved && !phrases.some(function(text) { return !Model.parseVoice(text, root.view) })) return false
    if (saved) textInput.forceActiveFocus()
    phrases.forEach(function(text) {
      var command = Model.parseVoice(text, root.view)
      if (!command || (command.command !== "save" && command.command !== "close")) root.applyPhrase(text)
    })
    return true
  }

  // The shell can close the overlay during a save.
  function reopen() {
    if (!root.opened && root.shell) root.shell.summon(root.pluginId, "resume")
  }

  function insertSpoken(text) {
    if (root.view === "notes") {
      root.setField(notes.filterInput, text.replace(/[.,!?;:]+$/, ""))
    } else if (tagsInput.activeFocus) {
      root.addTags(Model.spokenTags(text))
    } else if (sourceInput.activeFocus) {
      root.setField(sourceInput, Model.spokenSource(text))
    } else {
      textInput.forceActiveFocus()
      textInput.remove(textInput.selectionStart, textInput.selectionEnd)
      var before = textInput.text.charAt(textInput.cursorPosition - 1)
      textInput.insert(textInput.cursorPosition, (before && !/\s/.test(before) ? " " : "") + text)
    }
    root.endBurst()
  }

  // Unlike assigning the text, this can be undone.
  function setField(field, text) {
    field.remove(0, field.length)
    field.insert(0, text)
    field.cursorPosition = text.length
    root.endBurst()
  }

  function addTags(tags) {
    root.setField(tagsInput, Model.parseTags(tagsInput.text + " " + tags).join(", "))
  }

  function runVoice(command) {
    root.errorText = ""
    if (command.command === "type") root.type = command.value
    else if (command.command === "shareable") root.shareable = command.value
    else if (command.command === "tags") root.addTags(command.value)
    else if (command.command === "source") root.setField(sourceInput, command.value)
    else if (command.command === "focus") ({ text: textInput, tags: tagsInput, source: sourceInput })[command.value].forceActiveFocus()
    else if (command.command === "notes") root.showNotes()
    else if (command.command === "new") root.showCapture()
    else if (command.command === "open") notes.choose()
    else if (command.command === "move") notes.move(command.value)
    else if (command.command === "filter") root.setField(notes.filterInput, command.value)
    else if (command.command === "clear") root.setField(root.view === "notes" ? notes.filterInput : tagsInput.activeFocus ? tagsInput : sourceInput.activeFocus ? sourceInput : textInput, "")
    else if (command.command === "save") root.submit()
    else if (command.command === "close") root.advance("dismiss", null)
    // Last, because a changed field clears it.
    root.heardText = strings.t("voice.heard").arg(command.heard)
  }

  // Dictation tools without a recall hook type or paste into the field instead.
  function noticeInput(field) {
    var now = Date.now()
    if (!root.burst || root.burst.field !== field) root.burst = { field: field, before: field.settledText, started: now, changes: 0 }
    root.burst.changes++
    root.burst.last = now
    burstTimer.restart()
    if (field.text) root.heardText = ""
  }

  function endBurst() {
    root.burst = null
    burstTimer.stop()
    for (var i = 0; i < root.textFields.length; i++) root.textFields[i].settledText = root.textFields[i].text
  }

  // Runs the command in the text that just arrived and takes it out of the
  // field. Returns whether there was one.
  function settleBurst() {
    var burst = root.burst
    root.endBurst()
    if (!burst || root.busy) return false
    var added = Model.insertion(burst.before, burst.field.text)
    if (!added || !Model.isDictated(added.text.length, burst.changes, burst.last - burst.started)) return false
    var command = Model.parseVoice(added.text, root.view)
    if (!command) return false
    burst.field.remove(added.start, added.start + added.text.length)
    root.endBurst()
    root.runVoice(command)
    return true
  }

  // ---- saving

  function submit() {
    if (!root.busy && !textInput.text.trim()) {
      root.errorText = strings.t("error.EMPTY")
      return
    }
    // After an attempt, the saved note may differ from what was opened.
    if (root.editingId && !root.editChanged() && root.expected.length < 2) return root.showNotes()
    root.advance("submit", null)
  }

  function advance(event, reply) {
    var next = Model.step(root.phase, event, reply)
    root.phase = next.phase
    if (next.action === "start") root.startSave()
    else if (next.action === "stop") root.stopSave()
    else if (next.action === "saved") root.finishSave()
    else if (next.action === "fail") root.showFailure(reply)
    else if (next.action === "close") root.hide()
  }

  function startSave() {
    root.errorText = ""
    root.submittedAt = Date.now()
    var draft = root.readDraft()
    if (root.editingId && !root.copyId) {
      helper.payload = Model.message(root.editingId, draft, root.expected)
      root.expected = root.expected.concat([Model.draftContent(draft)])
    } else {
      helper.payload = Model.message(root.copyId || root.draftId, draft)
    }
    helper.stdinEnabled = true
    helper.running = true
    saveTimeout.restart()
  }

  function stopSave() {
    helper.signal(15)
    killTimeout.restart()
  }

  function finishSave() {
    var edited = root.editingId !== ""
    var copied = root.copyId !== ""
    if (edited) {
      root.leaveEdit(false)
    } else {
      root.loadDraft({ type: Model.TYPES[0], text: "", tags: "", source: "", shareable: false })
      root.draftId = Model.newId()
    }
    if (root.applyQueue(true)) {
      root.reopen()
    } else if (edited && root.opened) {
      // Coming back to the list, so its search and selection stay.
      root.view = "notes"
      root.showNotes()
      root.heardText = copied ? strings.t("notes.copied") : strings.t("notes.saved")
    } else {
      root.hide()
    }
    if (root.pluginId.endsWith("-dev")) console.log("recall-dev: saved in", Date.now() - root.submittedAt, "ms")
  }

  function showFailure(reply) {
    if (root.editingId && !root.copyId && (reply.code === "CONFLICT" || reply.code === "NOT_FOUND")) root.copyId = Model.newId()
    root.applyQueue(false)
    root.errorText = strings.t("error." + reply.code, reply.message || strings.t("error.REPLY"))
    root.reopen()
  }

  function finished(reply) {
    saveTimeout.stop()
    killTimeout.stop()
    root.advance("finished", root.phase === "stopping" && !reply.ok ? { ok: false, code: "TIMEOUT" } : reply)
  }

  function hide() {
    root.endBurst()
    root.opened = false
    if (root.shell) root.shell.hide(root.pluginId)
  }

  // ---- keys

  function moveFocus(from, offset) {
    var count = root.fields.length
    root.fields[(root.fields.indexOf(from) + offset + count) % count].forceActiveFocus()
  }

  // Every field calls this before handling a key itself.
  function handleKey(field, event) {
    event.accepted = true
    var control = event.modifiers & Qt.ControlModifier
    if (root.busy) return
    if (event.key === Qt.Key_Escape) {
      if (root.editingId) root.showNotes()
      else root.advance("dismiss", null)
    } else if (control && event.key === Qt.Key_L) {
      root.showNotes()
    } else if (control && event.key === Qt.Key_K) {
      root.showKeys()
    } else if (event.key === Qt.Key_Tab || event.key === Qt.Key_Backtab) {
      root.moveFocus(field, event.key === Qt.Key_Backtab || (event.modifiers & Qt.ShiftModifier) ? -1 : 1)
    } else if (control && event.key >= Qt.Key_1 && event.key < Qt.Key_1 + Model.TYPES.length) {
      root.type = Model.TYPES[event.key - Qt.Key_1]
    } else if ((event.key === Qt.Key_Return || event.key === Qt.Key_Enter) && !field.inputMethodComposing) {
      if (field === textInput && (event.modifiers & Qt.ShiftModifier)) {
        textInput.remove(textInput.selectionStart, textInput.selectionEnd)
        textInput.insert(textInput.cursorPosition, "\n")
      } else if (!root.settleBurst()) {
        // Some dictation tools press Enter after a phrase. After a command,
        // that must not save.
        root.submit()
      }
    } else {
      event.accepted = field !== shareableInput && root.handleTextKey(field, event)
    }
  }

  // Keys that work the same in every text box. Returns whether it was one.
  function handleTextKey(field, event) {
    if (event.matches(StandardKey.Undo) || event.matches(StandardKey.Redo)) {
      // Text brought back this way was not just dictated, so it is no command.
      if (event.matches(StandardKey.Undo)) field.undo()
      else field.redo()
      root.endBurst()
    } else if ((event.modifiers & Qt.ControlModifier) && (event.modifiers & Qt.ShiftModifier) && event.key === Qt.Key_V) {
      // Dictation over a terminal pastes with the terminal's shortcut.
      field.paste()
    } else {
      return false
    }
    return true
  }

  function handleNotesKey(event) {
    if ([Qt.Key_Control, Qt.Key_Shift, Qt.Key_Alt, Qt.Key_Meta].indexOf(event.key) !== -1) return
    event.accepted = true
    var control = event.modifiers & Qt.ControlModifier
    root.heardText = ""
    if (control && event.key === Qt.Key_D) {
      // Holding the key down must not confirm.
      if (!event.isAutoRepeat) notes.remove()
      return
    }
    // Any other key keeps the note.
    var asked = notes.deleting !== null
    notes.deleting = null
    if (event.key === Qt.Key_Escape) {
      if (!asked) root.advance("dismiss", null)
    } else if (event.key === Qt.Key_Up || event.key === Qt.Key_Down) {
      notes.move(event.key === Qt.Key_Up ? -1 : 1)
    } else if (event.key === Qt.Key_PageUp || event.key === Qt.Key_PageDown) {
      notes.move(event.key === Qt.Key_PageUp ? -5 : 5)
    } else if (control && event.key === Qt.Key_N) {
      root.showCapture()
    } else if (control && event.key === Qt.Key_K) {
      root.showKeys()
    } else if ((event.key === Qt.Key_Return || event.key === Qt.Key_Enter) && !notes.filterInput.inputMethodComposing) {
      if (!asked && !root.settleBurst()) notes.choose()
    } else {
      event.accepted = root.handleTextKey(notes.filterInput, event)
    }
  }

  function handleKeysKey(event) {
    event.accepted = true
    if (event.key === Qt.Key_Escape) root.leaveKeys()
    else if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) keys.launch()
    else event.accepted = false
  }

  // ---- the bottom line

  readonly property bool alarming: !busy && (view === "notes" ? notes.deleting !== null || notes.errorText !== "" : errorText !== "")

  function bottomLine() {
    if (root.busy) return strings.t("saving")
    if (root.view === "keys") return keys.lines ? strings.t("keys.hint.unset") : strings.t("keys.hint")
    if (root.view === "notes") {
      if (notes.deleting) return strings.t("notes.confirm").arg(Model.title(notes.deleting.text).slice(0, 60))
      return notes.errorText || root.heardText || strings.t("notes.hint") + "\n" + strings.t("notes.voice.hint")
    }
    if (root.errorText || root.heardText) return root.errorText || root.heardText
    if (root.editingId) return strings.t("edit.hint")
    return strings.t("hint") + "\n" + strings.t("voice.hint")
  }

  Commons.Translations {
    id: strings
    directory: Qt.resolvedUrl("i18n")
  }

  Process {
    id: helper
    property string payload: ""

    command: [root.launcher, "add", "--json", "-"]
    stdout: StdioCollector { id: helperOutput; waitForEnd: true }
    onStarted: {
      write(payload)
      payload = ""
      stdinEnabled = false
    }
    onExited: function(exitCode) { root.finished(Model.parseReply(exitCode, helperOutput.text)) }
    // A command that cannot start may stop running without ever exiting.
    onRunningChanged: {
      if (!running) Qt.callLater(function() {
        if (root.busy && !helper.running) root.finished({ ok: false, code: "START" })
      })
    }
  }

  Timer {
    id: saveTimeout
    interval: 5000
    onTriggered: root.advance("timeout", null)
  }

  Timer {
    id: burstTimer
    interval: 350
    onTriggered: root.settleBurst()
  }

  Timer {
    id: killTimeout
    interval: 1000
    onTriggered: helper.signal(9)
  }

  OverlayWindow {
    id: panel
    shown: root.opened
    WlrLayershell.namespace: "recall-capture"

    Rectangle {
      anchors.fill: parent
      color: Commons.Color.menu.scrim
    }

    MouseArea {
      anchors.fill: parent
      onClicked: root.advance("dismiss", null)
    }

    BorderSurface {
      id: card
      anchors.centerIn: parent
      width: Math.min(Style.space(560), panel.width - Style.gapsOut * 2)
      height: content.implicitHeight + contentTopInset + contentBottomInset
      radius: Style.cornerRadius
      color: Commons.Color.menu.background
      borderSpec: Border.surfaceSpec("menu", "border", Commons.Color.menu.border, Math.max(1, Style.space(2)))
      padding: Style.spacing.panelPadding

      MouseArea { anchors.fill: parent }

      Column {
        id: content
        x: card.contentLeftInset
        y: card.contentTopInset
        width: card.width - card.contentLeftInset - card.contentRightInset
        spacing: Style.space(10)

        NotesView {
          id: notes
          visible: root.view === "notes"
          width: parent.width
          launcher: root.launcher
          foreground: root.foreground
          fontFamily: root.fontFamily
          translations: strings
          unsaved: root.unsaved
          listHeight: Math.min(Style.space(360), panel.height * 0.5)
          onChosen: function(note) { root.editNote(note) }
          onDeleted: function(id) { root.setUnsaved(id, null) }
          onFilterEdited: root.noticeInput(notes.filterInput)
          filterInput.Keys.priority: Keys.BeforeItem
          filterInput.Keys.onPressed: function(event) { root.handleNotesKey(event) }
        }

        KeysView {
          id: keys
          visible: root.view === "keys"
          width: parent.width
          pluginId: root.pluginId
          foreground: root.foreground
          fontFamily: root.fontFamily
          translations: strings
          // The editor opens behind the overlay.
          onLaunched: root.hide()
          Keys.onPressed: function(event) { root.handleKeysKey(event) }
        }

        Text {
          visible: root.editingId !== "" && root.view === "capture"
          textFormat: Text.PlainText
          text: strings.t("edit.title")
          color: root.foreground
          font.family: root.fontFamily
          font.pixelSize: Style.font.body
          font.bold: true
        }

        ButtonGroup {
          visible: root.view === "capture"
          focusable: false
          options: Model.TYPES.map(function(type) { return { value: type, label: strings.t("type." + type) } })
          value: root.type
          foreground: root.foreground
          fontFamily: root.fontFamily
          onChanged: function(value) { if (!root.busy) root.type = value }
        }

        BorderSurface {
          visible: root.view === "capture"
          width: parent.width
          height: Math.min(Math.max(textInput.implicitHeight, Style.space(110)), panel.height * 0.5)
          radius: Style.cornerRadius
          color: Style.controlFill(textInput.activeFocus, textInput.hovered, root.foreground, Commons.Color.accent)
          borderSpec: Border.controlSpec(textInput.activeFocus ? "focus" : "normal", root.foreground, Commons.Color.accent)

          Flickable {
            id: textScroll
            anchors.fill: parent
            anchors.margins: Math.max(1, Style.space(2))
            contentWidth: width
            contentHeight: textInput.height
            clip: true
            boundsBehavior: Flickable.StopAtBounds

            // Not TextArea.flickable: inside this overlay its text is never drawn.
            Controls.TextArea {
              id: textInput
              width: textScroll.width
              property string settledText: ""
              onTextChanged: root.noticeInput(textInput)
              height: Math.max(implicitHeight, textScroll.height)
              textFormat: TextEdit.PlainText
              wrapMode: TextEdit.Wrap
              readOnly: root.busy
              placeholderText: strings.t("text.placeholder")
              placeholderTextColor: Qt.darker(root.foreground, 1.6)
              color: root.foreground
              selectionColor: Style.selectionFillFor(root.foreground, Commons.Color.accent)
              selectedTextColor: root.foreground
              font.family: root.fontFamily
              font.pixelSize: Style.font.title
              padding: Style.spacing.controlPaddingX
              background: null
              onCursorRectangleChanged: {
                var top = cursorRectangle.y - padding
                var bottom = cursorRectangle.y + cursorRectangle.height + padding
                if (top < textScroll.contentY) textScroll.contentY = Math.max(0, top)
                else if (bottom > textScroll.contentY + textScroll.height) textScroll.contentY = bottom - textScroll.height
              }
              Keys.priority: Keys.BeforeItem
              Keys.onPressed: function(event) { root.handleKey(textInput, event) }
            }
          }
        }

        TextField {
          id: tagsInput
          visible: root.view === "capture"
          property string settledText: ""
          onTextChanged: root.noticeInput(tagsInput)
          width: parent.width
          readOnly: root.busy
          foreground: root.foreground
          font.family: root.fontFamily
          placeholderText: strings.t("tags.placeholder")
          Keys.priority: Keys.BeforeItem
          Keys.onPressed: function(event) { root.handleKey(tagsInput, event) }
        }

        TextField {
          id: sourceInput
          visible: root.view === "capture"
          property string settledText: ""
          onTextChanged: root.noticeInput(sourceInput)
          width: parent.width
          readOnly: root.busy
          foreground: root.foreground
          font.family: root.fontFamily
          placeholderText: strings.t("source.placeholder")
          Keys.priority: Keys.BeforeItem
          Keys.onPressed: function(event) { root.handleKey(sourceInput, event) }
        }

        // ToggleSwitch has no keyboard handling of its own.
        Item {
          id: shareableInput
          visible: root.view === "capture"
          readonly property bool inputMethodComposing: false
          width: parent.width
          height: shareableSwitch.height
          Keys.onPressed: function(event) {
            if (event.key === Qt.Key_Space && !root.busy) {
              root.shareable = !root.shareable
              event.accepted = true
              return
            }
            root.handleKey(shareableInput, event)
            if (event.accepted) return
            // Text typed, pasted or dictated here belongs in the text box.
            var paste = event.key === Qt.Key_V && (event.modifiers & Qt.ControlModifier)
            if (!paste && !/^[^\u0000-\u001f\u007f]+$/.test(event.text)) return
            textInput.forceActiveFocus()
            textInput.cursorPosition = textInput.length
            if (paste) textInput.paste()
            else textInput.insert(textInput.length, event.text)
            event.accepted = true
          }

          Text {
            anchors.left: parent.left
            anchors.verticalCenter: parent.verticalCenter
            textFormat: Text.PlainText
            text: strings.t("shareable")
            color: root.foreground
            font.family: root.fontFamily
            font.pixelSize: Style.font.body
          }

          ToggleSwitch {
            id: shareableSwitch
            anchors.right: parent.right
            checked: root.shareable
            busy: root.busy
            hasCursor: shareableInput.activeFocus
            foreground: root.foreground
            onToggled: root.shareable = !root.shareable
          }
        }

        Button {
          visible: root.view !== "keys"
          bordered: true
          foreground: root.foreground
          fontFamily: root.fontFamily
          fontSize: Style.font.bodySmall
          text: strings.t("keys.button")
          onClicked: root.showKeys()
        }

        Text {
          width: parent.width
          textFormat: Text.PlainText
          wrapMode: Text.Wrap
          text: root.bottomLine()
          color: root.alarming ? Commons.Color.urgent : root.foreground
          opacity: root.alarming ? 1 : 0.58
          font.family: root.fontFamily
          font.pixelSize: Style.font.bodySmall
        }
      }
    }
  }
}
