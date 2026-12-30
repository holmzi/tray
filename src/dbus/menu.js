import Gio from "gi://Gio";
import GLib from "gi://GLib";

import { property } from "./properties.js";

const INTERFACE = "com.canonical.dbusmenu";
const FIELDS = [
    "label", "type", "enabled", "visible", "children-display",
    "toggle-type", "toggle-state", "icon-name", "icon-data",
];
const MAX_LAYOUT_BYTES = 4 * 1024 * 1024;
const MAX_ICON_BYTES = 256 * 1024;
const MAX_ITEMS_PER_PAGE = 256;

function menu_icon(values) {
    const name = property(values, "icon-name", "s");
    if (name && !name.includes("/") && name.length < 256)
        return new Gio.ThemedIcon({ name });

    const data = values["icon-data"];
    if (data?.get_type_string() === "ay" && data.get_size() > 0 && data.get_size() < MAX_ICON_BYTES)
        return new Gio.BytesIcon({ bytes: data.get_data_as_bytes() });

    return null;
}

function menu_items(layout) {
    const result = [];
    const children = layout.get_child_value(1).get_child_value(2);
    let separator = false;
    const count = Math.min(children.n_children(), MAX_ITEMS_PER_PAGE);

    for (let i = 0; i < count; i++) {
        const entry = children.get_child_value(i).get_variant();
        if (entry.get_type_string() !== "(ia{sv}av)")
            continue;

        const id = entry.get_child_value(0).get_int32();
        const values = entry.get_child_value(1).deepUnpack();
        if (property(values, "visible", "b") === false)
            continue;

        // Attach a separator to the next visible item and skip leading separators
        if (property(values, "type", "s") === "separator") {
            separator = result.length > 0;
            continue;
        }

        const label = property(values, "label", "s")?.slice(0, 512).replace(/_(_|.)/gu, "$1");
        const icon = menu_icon(values);
        if (!label && !icon)
            continue;

        const submenu = property(values, "children-display", "s") === "submenu" ||
            entry.get_child_value(2).n_children() !== 0;
        const enabled = property(values, "enabled", "b") !== false;
        const type = property(values, "toggle-type", "s");
        const checked = property(values, "toggle-state", "i") === 1;

        result.push({ id, label, icon, submenu, enabled, type, checked, separator });
        separator = false;
    }

    return result;
}

export class DBusMenu {
    constructor(item) {
        this._item = item;
        this._path = item.info.menu;
        this._opened = new Set();
    }

    watch(changed) {
        const { bus, owner } = this._item;
        this._subscription = bus.signal_subscribe(owner, INTERFACE, null, this._path, null,
            Gio.DBusSignalFlags.NONE, (_bus, _name, _path, _iface, signal) => {
                if (signal === "LayoutUpdated" || signal === "ItemsPropertiesUpdated")
                    changed();
            });
    }

    async load(id) {
        this._pending?.cancel();
        const pending = new Gio.Cancellable();
        this._pending = pending;

        // Let the app populate each submenu before its first layout request
        if (!this._opened.has(id)) {
            try {
                const params = new GLib.Variant("(i)", [id]);
                await this._item.call(this._path, INTERFACE, "AboutToShow", params, null, pending);
            } catch (error) {
                if (!(error instanceof GLib.Error))
                    throw error;
            }

            if (pending.is_cancelled())
                return null;

            this._opened.add(id);
            this._event(id, "opened");
        }

        // Read one level at a time as the user opens submenus
        const params = new GLib.Variant("(iias)", [id, 1, FIELDS]);
        const reply = await this._item.call(
            this._path, INTERFACE, "GetLayout", params, "(u(ia{sv}av))", pending
        );
        if (pending.is_cancelled())
            return null;

        return reply.get_size() <= MAX_LAYOUT_BYTES ? menu_items(reply) : [];
    }

    close(id) {
        if (this._opened.delete(id))
            this._event(id, "closed");
    }

    activate(id) {
        this._item.provide_activation_token();
        this._event(id, "clicked");
    }

    _event(id, name) {
        const data = new GLib.Variant("i", 0);
        const params = new GLib.Variant("(isvu)", [id, name, data, global.get_current_time()]);
        this._item.call(this._path, INTERFACE, "Event", params).catch(error => {
            if (name === "clicked" && !error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.warn(`Tray: menu action failed: ${error.message}`);
        });
    }

    destroy() {
        this._pending?.cancel();
        this._item.bus.signal_unsubscribe(this._subscription);

        for (const id of [...this._opened].reverse())
            this.close(id);
    }
}
