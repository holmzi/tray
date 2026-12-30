import Clutter from "gi://Clutter";
import St from "gi://St";

import { gettext as _ } from "resource:///org/gnome/shell/extensions/extension.js";
import * as Main from "resource:///org/gnome/shell/ui/main.js";
import * as PanelMenu from "resource:///org/gnome/shell/ui/panelMenu.js";

function panel_index(box, container) {
    if (box !== "right")
        return -1;

    // Place the tray after the keyboard indicator or first in the right box
    const keyboard = Main.panel.statusArea.keyboard?.container;
    const children = Main.panel._rightBox.get_children().filter(child => child !== container);
    return children.indexOf(keyboard) + 1;
}

export function create_button() {
    const button = new PanelMenu.Button(0.5, _("System Tray"));
    button.add_style_class_name("tray-button");

    const dot = new St.Widget({
        style_class: "app-grid-running-dot tray-attention",
        x_expand: true,
        y_expand: true,
        x_align: Clutter.ActorAlign.END,
        y_align: Clutter.ActorAlign.START,
    });

    const content = new St.Widget({ layout_manager: new Clutter.BinLayout() });
    content.add_child(new St.Icon({
        style_class: "system-status-icon",
        icon_name: "view-more-horizontal-symbolic",
    }));
    content.add_child(dot);
    button.add_child(content);

    return { button, dot };
}

// Keep the button in place when Shell adds another indicator
function watch_position(button, box) {
    if (box === "center")
        return;

    const { container } = button;
    const parent = container.get_parent();

    parent.connectObject("child-added", () => {
        const index = box === "right" ? panel_index(box, container) : parent.get_n_children() - 1;
        if (container.get_parent() === parent && parent.get_child_at_index(index) !== container)
            parent.set_child_at_index(container, index);
    }, button);
}

export function mount_button(button, role, settings) {
    const box = settings.get_string("panel-position");
    Main.panel.addToStatusArea(role, button, panel_index(box), box);
    watch_position(button, box);

    settings.connectObject("changed::panel-position", () => {
        button.menu.close({ animate: false });

        const position = settings.get_string("panel-position");
        const { container } = button;
        const parent = container.get_parent();
        parent.disconnectObject(button);
        parent.remove_child(container);

        Main.panel[`_${position}Box`].insert_child_at_index(container, panel_index(position));
        watch_position(button, position);
    }, button);
}
