import Gio from "gi://Gio";
import Shell from "gi://Shell";

import { gettext as _ } from "resource:///org/gnome/shell/extensions/extension.js";
import * as Main from "resource:///org/gnome/shell/ui/main.js";

import { BackgroundMonitor } from "../dbus/monitor.js";

function activate(app) {
    Main.overview.hide();
    app.activate();
    return true;
}

function background_entries(system, apps) {
    const entries = [];
    for (const [app_id, message] of apps) {
        const app = system.lookup_app(`${app_id}.desktop`);
        if (!app)
            continue;

        const label = app.get_name();
        const tooltip = message ? `${label}\n${message}` : label;
        entries.push({ app, info: { id: app.get_id(), label, tooltip } });
    }

    return entries.sort((a, b) => a.info.label.localeCompare(b.info.label));
}

export class BackgroundApps {
    constructor(tray) {
        this._tray = tray;
        this._items = new Map();
        this._monitor = new BackgroundMonitor();
    }

    start() {
        this._system = Shell.AppSystem.get_default();
        this._quick_settings = Main.panel.statusArea.quickSettings;
        this._quick_settings.menu.connectObject("open-state-changed", () => this._sync_toggle(), this);

        this._monitor.start(apps => this._sync(apps)).catch(error => {
            console.error("Tray: cannot display background apps", error);
        });
    }

    // Hide the Quick Settings entry only while Tray has background apps
    _sync_toggle() {
        if (!this._items.size) {
            this._restore_toggle();
            return;
        }

        if (this._toggle)
            return;

        const toggle = this._quick_settings._backgroundApps?.quickSettingsItems[0];
        if (!toggle?._syncVisibility)
            return;

        this._toggle = toggle;
        toggle.menu.close({ animate: false });
        toggle.connectObject("notify::visible", () => {
            if (toggle.visible)
                toggle.hide();
        }, this);
        toggle.hide();
    }

    _restore_toggle() {
        this._toggle?.disconnectObject(this);
        this._toggle?._syncVisibility();
        this._toggle = null;
    }

    _sync(apps) {
        const previous = this._items;
        this._items = new Map();

        // Reuse each desktop app once even if several IDs resolve to it
        for (const { app, info } of background_entries(this._system, apps)) {
            const { id, tooltip } = info;
            if (this._items.has(id))
                continue;

            const item = previous.get(id) ?? this._create_item(app);
            previous.delete(id);
            this._items.set(id, item);

            if (item.info?.tooltip === tooltip)
                continue;

            item.info = info;
            this._tray.update(item);
        }

        // Cancel pending quit requests for apps that left the list
        for (const item of previous.values()) {
            item.pending.cancel();
            this._tray.remove(item);
        }

        this._sync_toggle();
    }

    _create_item(app) {
        const pending = new Gio.Cancellable();
        const open = () => activate(app);
        const quit = async () => {
            try {
                await app.activate_action("quit", null, 0, -1, pending);
            } catch (error) {
                if (!pending.is_cancelled())
                    Main.notifyError(_("Could not quit %s").format(app.get_name()), error.message);
            }
        };

        const actions = [
            { label: _("Open"), activate: open },
            { label: _("Quit"), activate: quit },
        ];

        const settings = this._system.lookup_app("gnome-applications-panel.desktop");
        if (settings && Main.sessionMode.allowSettings)
            actions.push({ label: _("App Settings"), activate: () => activate(settings) });

        return { app, activate: open, actions, pending };
    }

    destroy() {
        this._monitor.destroy();
        this._quick_settings?.menu.disconnectObject(this);
        this._restore_toggle();

        for (const item of this._items.values())
            item.pending.cancel();
        this._items.clear();
    }
}
