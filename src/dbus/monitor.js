import Gio from "gi://Gio";
import GLib from "gi://GLib";

import { property } from "./properties.js";

const MONITOR = "org.freedesktop.background.Monitor";
const MAX_LIST_BYTES = 1024 * 1024;

function read_apps(value) {
    const apps = new Map();
    if (
        value?.get_type_string() !== "aa{sv}" ||
        value.get_size() > MAX_LIST_BYTES ||
        value.n_children() > 512
    )
        return apps;

    for (const row of value.deepUnpack()) {
        const id = property(row, "app_id", "s");
        if (!id || id.includes("/") || id.length > 255)
            continue;

        // Keep a nonempty message when several instances share an app ID
        const message = property(row, "message", "s")?.slice(0, 2048);
        if (message || !apps.has(id))
            apps.set(id, message);
    }

    return apps;
}

export class BackgroundMonitor {
    async start(changed) {
        this._pending = new Gio.Cancellable();
        const proxy = new Gio.DBusProxy({
            g_bus_type: Gio.BusType.SESSION,
            g_name: MONITOR,
            g_object_path: "/org/freedesktop/background/monitor",
            g_interface_name: MONITOR,
            g_flags: Gio.DBusProxyFlags.DO_NOT_AUTO_START | Gio.DBusProxyFlags.GET_INVALIDATED_PROPERTIES,
        });

        try {
            await proxy.init_async(GLib.PRIORITY_DEFAULT, this._pending);
        } catch (error) {
            if (!this._pending.is_cancelled())
                console.warn(`Tray: cannot monitor background apps: ${error.message}`);
            return;
        }

        if (this._pending.is_cancelled())
            return;

        this._proxy = proxy;
        const sync = () => {
            const apps = proxy.g_name_owner ? proxy.get_cached_property("BackgroundApps") : null;
            changed(read_apps(apps));
        };

        proxy.connectObject("g-properties-changed", sync, "notify::g-name-owner", sync, this);
        sync();
    }

    destroy() {
        this._pending?.cancel();
        this._proxy?.disconnectObject(this);
    }
}
