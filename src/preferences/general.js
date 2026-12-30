import Adw from "gi://Adw";
import Gio from "gi://Gio";
import Gtk from "gi://Gtk?version=4.0";

import { gettext as _ } from "resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js";

function toggle(settings, key, title, subtitle = "") {
    const row = new Adw.SwitchRow({ title, subtitle, use_markup: false });
    settings.bind(key, row, "active", Gio.SettingsBindFlags.DEFAULT);
    return row;
}

function choice(settings, handlers, key, title, options) {
    const values = Object.keys(options);
    const row = new Adw.ComboRow({
        title,
        use_markup: false,
        model: Gtk.StringList.new(Object.values(options)),
    });

    // Map the stored name to the selected row even after a reset
    const update = () => {
        row.selected = values.indexOf(settings.get_string(key));
    };

    settings.bind_writable(key, row, "sensitive", false);
    handlers.push(settings.connect(`changed::${key}`, update));
    update();

    row.connect("notify::selected", () => {
        const value = values[row.selected];
        if (value === undefined || value === settings.get_string(key))
            return;

        if (!settings.set_string(key, value))
            update();
    });

    return row;
}

export function add_general_page(window, settings, handlers) {
    const page = new Adw.PreferencesPage({
        title: _("General"),
        icon_name: "view-more-horizontal-symbolic",
    });
    window.add(page);

    const behavior = new Adw.PreferencesGroup({ title: _("Behavior") });
    behavior.add(toggle(settings, "close-on-leave", _("Close When Pointer Leaves the Tray")));
    behavior.add(toggle(settings, "close-after-activation", _("Close After Activating an Icon")));
    behavior.add(toggle(settings, "remember-order", _("Remember Icon Order")));
    behavior.add(toggle(settings, "show-attention", _("Show Attention Indicator"),
        _("Show when an app needs attention")));
    page.add(behavior);

    const actions = new Adw.PreferencesGroup({
        title: _("Actions"),
        description: _("Choose what happens when you click or scroll on a tray icon"),
    });
    const click_actions = {
        activate: _("Activate"),
        secondary: _("Secondary Action"),
        menu: _("Open Menu"),
        none: _("None"),
    };

    actions.add(choice(settings, handlers, "left-click", _("Left Click"), click_actions));
    actions.add(choice(settings, handlers, "middle-click", _("Middle Click"), click_actions));
    actions.add(choice(settings, handlers, "right-click", _("Right Click"), click_actions));
    actions.add(choice(settings, handlers, "scrolling", _("Scrolling"), {
        forward: _("Forward to App"),
        reverse: _("Reverse Direction"),
        none: _("None"),
    }));
    page.add(actions);

    const appearance = new Adw.PreferencesGroup({ title: _("Appearance") });
    appearance.add(choice(settings, handlers, "panel-position", _("Panel Position"), {
        right: _("Right"),
        center: _("Center"),
        left: _("Left"),
    }));

    const key = settings.settings_schema.get_key("icons-per-row");
    const [, [min, max]] = key.get_range().recursiveUnpack();
    const columns = Adw.SpinRow.new_with_range(min, max, 1);
    columns.title = _("Icons per Row");
    settings.bind("icons-per-row", columns, "value", Gio.SettingsBindFlags.DEFAULT);

    appearance.add(columns);
    appearance.add(toggle(settings, "tooltips", _("Show Tooltips")));
    page.add(appearance);

    return page;
}
