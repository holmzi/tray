import Gio from "gi://Gio";
import GLib from "gi://GLib";

import { Indicator } from "./indicator.js";
import { Watcher } from "./watcher.js";

const NAMESPACES = ["org.kde", "org.freedesktop"];

export class TrayService {
    constructor(tray) {
        this._tray = tray;
        this._items = new Map();
        this._watchers = [];
        this._pending = new Gio.Cancellable();
    }

    start() {
        const address = GLib.getenv("DBUS_SESSION_BUS_ADDRESS");
        if (!address)
            throw new Error("Missing session bus address");

        // Use a separate connection so disabling Tray releases its bus names
        const flags = Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT |
            Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION;
        Gio.DBusConnection.new_for_address(address, flags, null, this._pending, (_source, result) => {
            try {
                const bus = Gio.DBusConnection.new_for_address_finish(result);
                if (this._pending.is_cancelled()) {
                    bus.close(null, null);
                    return;
                }

                this.bus = bus;
                for (const namespace of NAMESPACES) {
                    const watcher = new Watcher(this, namespace);
                    this._watchers.push(watcher);
                    watcher.start();
                }
            } catch (error) {
                if (!this._pending.is_cancelled()) {
                    console.error("Tray: cannot start tray service", error);
                    this.destroy();
                }
            }
        });
    }

    // Share one indicator across the KDE and freedesktop watchers
    acquire(owner, path, namespace) {
        const key = owner + path;
        const entry = this._items.get(key);
        if (entry) {
            entry.references++;
            return entry.item;
        }

        const item = new Indicator(this.bus, owner, path, namespace, indicator =>
            this._tray.update(indicator)
        );
        item.start();
        this._items.set(key, { item, references: 1 });
        return item;
    }

    release(item) {
        const key = item.owner + item.path;
        const entry = this._items.get(key);
        if (--entry.references > 0)
            return;

        this._items.delete(key);
        item.destroy();
        if (!this._pending.is_cancelled())
            this._tray.remove(item);
    }

    destroy() {
        this._pending.cancel();

        for (const watcher of this._watchers)
            watcher.destroy();
        this._watchers.length = 0;

        this.bus?.close(null, null);
        this.bus = null;
    }
}
