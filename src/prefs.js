import Adw from "gi://Adw";
import Gio from "gi://Gio";

import {
    ExtensionPreferences,
    gettext as _,
} from "resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js";

import { add_general_page } from "./preferences/general.js";

function confirm_reset(window, settings) {
    const dialog = new Adw.AlertDialog({
        heading: _("Reset All Settings?"),
        body: _("This will restore Tray's default settings and clear the saved icon order."),
        close_response: "cancel",
        default_response: "cancel",
    });

    dialog.add_response("cancel", _("Cancel"));
    dialog.add_response("reset", _("Reset"));
    dialog.set_response_appearance("reset", Adw.ResponseAppearance.DESTRUCTIVE);

    // Reset writable preferences and the saved icon order in one change
    dialog.connect("response::reset", () => {
        const batch = new Gio.Settings({ settings_schema: settings.settings_schema });
        batch.delay();

        for (const key of batch.settings_schema.list_keys()) {
            if (batch.is_writable(key))
                batch.reset(key);
        }

        batch.apply();
    });

    dialog.present(window);
}

export default class TrayPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        window.set_default_size(660, 680);
        window.search_enabled = true;

        // Disconnect all settings handlers when this window closes
        const settings = this.getSettings();
        const handlers = [];
        window.connect("close-request", () => {
            for (const id of handlers.splice(0))
                settings.disconnect(id);
            return false;
        });

        const page = add_general_page(window, settings, handlers);
        const group = new Adw.PreferencesGroup();
        const reset = new Adw.ButtonRow({ title: _("Reset All Settings") });
        reset.add_css_class("destructive-action");
        reset.connect("activated", () => confirm_reset(window, settings));
        group.add(reset);
        page.add(group);

        const keys = settings.settings_schema.list_keys();
        const update_reset = () => {
            reset.sensitive = keys.some(key =>
                settings.is_writable(key) && settings.get_user_value(key) !== null
            );
        };

        handlers.push(settings.connect("changed", update_reset));
        handlers.push(settings.connect("writable-changed", update_reset));
        update_reset();
    }
}
