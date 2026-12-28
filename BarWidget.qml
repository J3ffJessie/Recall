import QtQuick
import qs.Commons as Commons
import qs.Ui

// The bar icon: a left click opens the form, a right click the saved notes, and
// a middle click the key setup.
BarWidget {
  id: root

  // This entry in the bar is also what keeps the overlay enabled, so the icon
  // can be hidden without removing it.
  readonly property bool showBarIcon: root.setting("showBarIcon", true) !== false

  implicitWidth: root.showBarIcon ? button.implicitWidth : 0
  implicitHeight: root.showBarIcon ? button.implicitHeight : 0

  // The bar sets moduleName to the plugin's ID, so the dev copy opens itself.
  function toggle(payload) {
    if (root.bar && root.bar.shell) root.bar.shell.toggle(root.moduleName, payload)
  }

  Commons.Translations {
    id: strings
    directory: Qt.resolvedUrl("i18n")
  }

  WidgetButton {
    id: button
    anchors.fill: parent
    visible: root.showBarIcon
    bar: root.bar
    text: "󰺿"
    tooltipText: strings.t("bar.tooltip")
    onPressed: function(mouseButton) {
      if (mouseButton === Qt.LeftButton) root.toggle("{}")
      else if (mouseButton === Qt.RightButton) root.toggle("notes")
      else if (mouseButton === Qt.MiddleButton) root.toggle("keys")
    }
  }
}
