import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "CaptureModel.js" as Model

// The keys that open recall, and the way to Omarchy's keybindings file. This
// only reads what is bound: the user makes every change to that file.
Column {
  id: root

  property string pluginId: ""
  property color foreground: Commons.Color.menu.text
  property string fontFamily: Style.font.menuFamily
  property var translations: null

  property var binds: []
  property bool loaded: false
  readonly property var keys: Model.boundKeys(binds)
  // Lines for the keys that are not set up, to paste into the file.
  readonly property string lines: loaded ? Model.bindLines(binds, pluginId) : ""

  signal launched()

  spacing: Style.space(10)

  function refresh() {
    root.loaded = false
    reader.running = true
  }

  // Opens what Setup > Keyboard > Keybindings in the Omarchy menu opens.
  function launch() {
    if (root.lines) Quickshell.execDetached(["wl-copy", "--", root.lines])
    Quickshell.execDetached(["omarchy-launch-editor", Quickshell.env("HOME") + "/.config/hypr/bindings.lua"])
    root.launched()
  }

  Process {
    id: reader
    command: ["hyprctl", "binds", "-j"]
    stdout: StdioCollector { id: readerOutput; waitForEnd: true }
    onExited: function(exitCode) {
      var found = Model.parseBinds(exitCode, readerOutput.text)
      root.binds = found || []
      root.loaded = found !== null
    }
  }

  Text {
    textFormat: Text.PlainText
    text: root.translations.t("keys.title")
    color: root.foreground
    font.family: root.fontFamily
    font.pixelSize: Style.font.body
    font.bold: true
  }

  Repeater {
    model: [
      { label: root.translations.t("keys.capture"), key: root.keys.capture },
      { label: root.translations.t("keys.notes"), key: root.keys.notes }
    ]

    delegate: Item {
      id: row
      required property var modelData
      width: root.width
      height: label.implicitHeight

      Text {
        id: label
        anchors.left: parent.left
        textFormat: Text.PlainText
        text: row.modelData.label
        color: root.foreground
        font.family: root.fontFamily
        font.pixelSize: Style.font.body
      }

      Text {
        anchors.right: parent.right
        visible: root.loaded
        textFormat: Text.PlainText
        text: row.modelData.key || root.translations.t("keys.unset")
        color: root.foreground
        opacity: row.modelData.key ? 1 : 0.58
        font.family: root.fontFamily
        font.pixelSize: Style.font.body
      }
    }
  }

  Text {
    visible: root.lines !== ""
    width: parent.width
    textFormat: Text.PlainText
    wrapMode: Text.WrapAnywhere
    text: root.lines
    color: root.foreground
    opacity: 0.8
    font.family: root.fontFamily
    font.pixelSize: Style.font.bodySmall
  }

  Button {
    bordered: true
    hasCursor: root.activeFocus
    foreground: root.foreground
    fontFamily: root.fontFamily
    text: root.lines ? root.translations.t("keys.copy") : root.translations.t("keys.open")
    onClicked: root.launch()
  }
}
