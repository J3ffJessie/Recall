import QtQuick
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "CaptureModel.js" as Model

// The saved notes: a search box over a list. It lists and deletes through the
// recall command. Capture.qml handles the keys and edits the chosen note.
Column {
  id: root

  property string launcher: ""
  property color foreground: Commons.Color.menu.text
  property string fontFamily: Style.font.menuFamily
  property var translations: null
  property real listHeight: Style.space(320)
  // Edits that were left without saving, by note ID.
  property var unsaved: ({})

  readonly property alias filterInput: filterInput
  property var notes: []
  readonly property var shown: Model.filterNotes(notes, filterInput.text)
  // Whether older notes were left out, because the list would be too large.
  property bool more: false
  property bool loaded: false
  property string errorText: ""

  // The note Ctrl+D was pressed on once.
  property var deleting: null

  signal chosen(var note)
  signal deleted(string id)
  signal filterEdited()

  spacing: Style.space(10)

  function refresh() {
    if (lister.running) lister.again = true
    else lister.running = true
  }

  function reset() {
    root.errorText = ""
    root.deleting = null
    filterInput.text = ""
    list.currentIndex = 0
  }

  function move(offset) {
    if (!root.shown.length) return
    list.currentIndex = Math.max(0, Math.min(root.shown.length - 1, list.currentIndex + offset))
  }

  function choose() {
    var note = root.shown[list.currentIndex]
    if (note) root.chosen(note)
  }

  // The first call asks, and the second deletes the note that was asked about.
  function remove() {
    if (remover.running) return
    if (!root.deleting) {
      root.errorText = ""
      root.deleting = root.shown[list.currentIndex] || null
      return
    }
    remover.noteId = root.deleting.id
    root.deleting = null
    remover.finished = false
    remover.running = true
  }

  function listed(reply) {
    lister.finished = true
    lister.output = null
    if (reply) {
      // A new model moves the selection, so put it back.
      var index = list.currentIndex
      root.notes = reply.notes
      root.more = reply.more
      list.currentIndex = Math.max(0, Math.min(root.shown.length - 1, index))
      root.loaded = true
    } else {
      root.errorText = root.translations.t("notes.error.list")
    }
  }

  function removed(exitCode) {
    remover.finished = true
    if (exitCode === 0) {
      root.errorText = removerErrors.text ? root.translations.t("notes.error.traces") : ""
      root.deleted(remover.noteId)
    } else {
      root.errorText = root.translations.t("notes.error.delete")
    }
    root.refresh()
  }

  Process {
    id: lister
    property bool again: false
    property bool finished: false
    property var output: null

    command: [root.launcher, "list", "--json", "--max-bytes", String(Model.MAX_LIST_BYTES)]
    // With no marker, output is passed on as it arrives and never piles up here.
    stdout: SplitParser {
      splitMarker: ""
      onRead: function(data) { if (lister.output && !lister.output.add(data)) lister.signal(9) }
    }
    onExited: function(exitCode) { root.listed(Model.parseNotes(exitCode, lister.output ? lister.output.text() : "")) }
    onRunningChanged: {
      if (running) {
        finished = false
        output = Model.collector(Model.MAX_LIST_BYTES)
        return
      }
      // A command that cannot start may stop running without ever exiting.
      Qt.callLater(function() {
        if (lister.running) return
        if (!lister.finished) root.listed(null)
        if (lister.again) {
          lister.again = false
          lister.running = true
        }
      })
    }
  }

  Process {
    id: remover
    property string noteId: ""
    property bool finished: true

    command: [root.launcher, "rm", noteId, "--yes"]
    stderr: StdioCollector { id: removerErrors; waitForEnd: true }
    onExited: function(exitCode) { root.removed(exitCode) }
    onRunningChanged: {
      if (!running) Qt.callLater(function() {
        if (!remover.running && !remover.finished) root.removed(1)
      })
    }
  }

  Timer {
    interval: 6000
    running: lister.running || remover.running
    onTriggered: {
      lister.signal(9)
      remover.signal(9)
    }
  }

  TextField {
    id: filterInput
    property string settledText: ""
    width: parent.width
    foreground: root.foreground
    font.family: root.fontFamily
    placeholderText: root.translations.t("notes.placeholder")
    onTextChanged: {
      root.deleting = null
      list.currentIndex = 0
      root.filterEdited()
    }
  }

  ListView {
    id: list
    width: parent.width
    height: root.listHeight
    clip: true
    boundsBehavior: Flickable.StopAtBounds
    highlightMoveDuration: 0
    spacing: Style.space(2)
    model: root.shown
    footer: root.more ? moreNotes : null

    Component {
      id: moreNotes

      Text {
        width: list.width
        padding: Style.spacing.controlPaddingX
        textFormat: Text.PlainText
        text: root.translations.t("notes.more")
        wrapMode: Text.Wrap
        color: root.foreground
        opacity: 0.58
        font.family: root.fontFamily
        font.pixelSize: Style.font.bodySmall
      }
    }

    delegate: Rectangle {
      id: row
      required property var modelData
      required property int index
      readonly property bool current: ListView.isCurrentItem

      width: ListView.view.width
      height: lines.implicitHeight + Style.space(12)
      radius: Style.cornerRadius
      color: current ? Style.selectionFillFor(root.foreground, Commons.Color.accent) : "transparent"

      Column {
        id: lines
        anchors.verticalCenter: parent.verticalCenter
        x: Style.spacing.controlPaddingX
        width: parent.width - 2 * x
        spacing: Style.space(2)

        Text {
          width: parent.width
          textFormat: Text.PlainText
          text: Model.title(row.modelData.text)
          elide: Text.ElideRight
          maximumLineCount: 1
          color: root.foreground
          font.family: root.fontFamily
          font.pixelSize: Style.font.body
        }

        Text {
          width: parent.width
          textFormat: Text.PlainText
          text: [
            root.translations.t("type." + row.modelData.type),
            new Date(row.modelData.created_at).toLocaleDateString(Qt.locale(Commons.I18n.formatLocale), Locale.ShortFormat),
            row.modelData.tags.map(function(tag) { return "#" + tag }).join(" "),
            row.modelData.shareable ? root.translations.t("shareable") : "",
            root.unsaved[row.modelData.id] ? root.translations.t("notes.unsaved") : ""
          ].filter(Boolean).join("  ")
          elide: Text.ElideRight
          maximumLineCount: 1
          color: root.foreground
          opacity: 0.58
          font.family: root.fontFamily
          font.pixelSize: Style.font.bodySmall
        }
      }

      MouseArea {
        anchors.fill: parent
        onClicked: {
          root.deleting = null
          list.currentIndex = row.index
          root.choose()
        }
      }
    }

    Text {
      anchors.centerIn: parent
      visible: root.loaded && !root.shown.length
      textFormat: Text.PlainText
      text: root.notes.length ? root.translations.t("notes.none") : root.translations.t("notes.empty")
      color: root.foreground
      opacity: 0.58
      font.family: root.fontFamily
      font.pixelSize: Style.font.body
    }
  }
}
