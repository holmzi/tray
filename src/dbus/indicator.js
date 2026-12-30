import Gio from "gi://Gio";
import GLib from "gi://GLib";
import Shell from "gi://Shell";

import { property } from "./properties.js";

const PROPERTIES = "org.freedesktop.DBus.Properties";
const MAX_PROPERTIES_SIZE = 8 * 1024 * 1024;
const REFRESH_DELAY = 40;

function plain_text(value) {
    return value.slice(0, 2048).replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]*>/g, "")
        .replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", "\"")
        .replaceAll("&apos;", "'").replaceAll("&amp;", "&").trim();
}

function find_app(...names) {
    const apps = Shell.AppSystem.get_default();

    for (const name of names) {
        if (!name || name.includes("/"))
            continue;

        const id = name.endsWith(".desktop") ? name : `${name}.desktop`;
        const app = apps.lookup_app(id);
        if (app)
            return app;
    }

    return null;
}

function describe(values) {
    const tooltip = values.ToolTip;
    let title = "";
    let body = "";
    if (tooltip?.get_type_string() === "(sa(iiay)ss)") {
        title = plain_text(tooltip.get_child_value(2).deepUnpack());
        body = plain_text(tooltip.get_child_value(3).deepUnpack());
    }

    const id = property(values, "Id", "s")?.trim().slice(0, 256);
    const name = property(values, "Title", "s")?.trim().slice(0, 256);
    const icon = property(values, "IconName", "s")?.slice(0, 256);

    // Resolve desktop IDs supplied as titles or icon names
    const app = find_app(id, name?.includes(".") ? name : null, icon?.replace(/-symbolic$/, ""));
    const app_id = app?.get_id();
    const use_app_name = app && (app_id === name || app_id === `${name}.desktop`);
    const display_name = use_app_name ? app.get_name() : name;
    const label = title && title !== name ? title : display_name || id || icon || "";
    const path = property(values, "Menu", "o");

    return {
        id: use_app_name ? app_id : id || name || (icon?.includes("/") ? null : icon),
        app_id,
        app_icon: app?.get_icon(),
        label,
        tooltip: body && body !== label ? [label, body].filter(Boolean).join("\n") : label,
        status: property(values, "Status", "s") ?? "Active",
        menu: path && path !== "/" && path !== "/NO_DBUSMENU" ? path : null,
        menu_only: property(values, "ItemIsMenu", "b") === true,
    };
}

export class Indicator {
    constructor(bus, owner, path, namespace, updated) {
        this.bus = bus;
        this.owner = owner;
        this.path = path;

        this._updated = updated;
        this._pending = new Gio.Cancellable();

        this._interfaces = [namespace, namespace === "org.kde" ? "org.freedesktop" : "org.kde"]
            .map(prefix => `${prefix}.StatusNotifierItem`);
    }

    start() {
        this._subscription = this.bus.signal_subscribe(this.owner, null, null, this.path, null,
            Gio.DBusSignalFlags.NONE, (_bus, _sender, _path, iface, signal, params) => {
                this._on_signal(iface, signal, params);
            });

        this.refresh();
    }

    _on_signal(iface, signal, params) {
        const changed = iface === PROPERTIES && signal === "PropertiesChanged" &&
            params.get_type_string() === "(sa{sv}as)" &&
            this._interfaces.includes(params.get_child_value(0).deepUnpack());
        const notified = this._interfaces.includes(iface) && /^(XAyatana)?New/.test(signal);

        if (!changed && !notified)
            return;

        // Keep a status change that arrives during a property read
        if (signal === "NewStatus" && params.get_type_string() === "(s)" && params.get_size() < 128) {
            const status = params.get_child_value(0);
            if (this._loading)
                this._live_status = status;

            if (this.info) {
                this.values.Status = status;
                this.info = { ...this.info, status: status.deepUnpack() };
                this._updated(this);
                return;
            }
        }

        // Read only the tooltip if every signal in this batch concerns it
        const tooltip_only = signal === "NewToolTip";
        if (this._refresh_id) {
            this._tooltip_only &&= tooltip_only;
            return;
        }

        this._tooltip_only = tooltip_only;
        this._refresh_id = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, REFRESH_DELAY, () => {
            this._refresh_id = 0;
            this.refresh(this._tooltip_only);
        });
    }

    async refresh(tooltip_only = false) {
        if (this._loading) {
            this._dirty = true;
            return;
        }

        this._loading = true;
        try {
            if (tooltip_only && this.info && await this._refresh_tooltip())
                return;
            if (!this._pending.is_cancelled())
                await this._refresh_properties();
        } catch (error) {
            if (!this._pending.is_cancelled())
                console.error(`Tray: cannot refresh ${this.owner}${this.path}`, error);
        } finally {
            this._live_status = null;
            this._loading = false;

            if (this._dirty && !this._pending.is_cancelled()) {
                this._dirty = false;
                this.refresh();
            }
        }
    }

    async _refresh_tooltip() {
        const params = new GLib.Variant("(ss)", [this._interface, "ToolTip"]);
        let reply;
        try {
            reply = await this.call(this.path, PROPERTIES, "Get", params, "(v)");
        } catch (error) {
            if (error instanceof GLib.Error)
                return false;
            throw error;
        }

        if (this._pending.is_cancelled() || reply.get_size() > MAX_PROPERTIES_SIZE)
            return false;

        [this.values.ToolTip] = reply.deepUnpack();
        this.info = describe(this.values);
        this._updated(this);
        return true;
    }

    // Try both interfaces until one returns a usable indicator
    async _refresh_properties() {
        for (const iface of this._interface ? [this._interface] : this._interfaces) {
            let reply;
            try {
                const params = new GLib.Variant("(s)", [iface]);
                reply = await this.call(this.path, PROPERTIES, "GetAll", params, "(a{sv})");
            } catch (error) {
                if (this._pending.is_cancelled())
                    return;
                if (!(error instanceof GLib.Error))
                    throw error;
                if (!this.info)
                    continue;

                if (error.matches(Gio.DBusError, Gio.DBusError.UNKNOWN_OBJECT)) {
                    this.info = { ...this.info, status: "Passive" };
                    this._updated(this);
                } else if (!error.matches(Gio.DBusError, Gio.DBusError.NAME_HAS_NO_OWNER)) {
                    console.warn(`Tray: cannot read ${this.owner}${this.path}: ${error.message}`);
                }
                return;
            }

            if (this._pending.is_cancelled() || reply.get_size() > MAX_PROPERTIES_SIZE)
                return;

            const [values] = reply.deepUnpack();
            if (this._live_status)
                values.Status = this._live_status;

            const info = describe(values);
            if (!info.label && !values.IconPixmap && !info.menu)
                continue;

            this._interface = iface;
            this.values = values;
            this.info = info;
            this._updated(this);
            return;
        }
    }

    call(path, iface, method, params, type = null, cancellable = this._pending) {
        const reply_type = type ? new GLib.VariantType(type) : null;
        return this.bus.call(
            this.owner, path, iface, method, params, reply_type,
            Gio.DBusCallFlags.NO_AUTO_START, 3000, cancellable
        );
    }

    provide_activation_token() {
        if (this._no_tokens)
            return;

        const context = global.create_app_launch_context(0, -1);
        const token = context.get_startup_notify_id(null, []);
        if (!token)
            return;

        const params = new GLib.Variant("(s)", [token]);
        this.call(this.path, this._interface, "ProvideXdgActivationToken", params).catch(error => {
            this._no_tokens = error.matches?.(Gio.DBusError, Gio.DBusError.UNKNOWN_METHOD);
        });
    }

    activate(secondary, coords) {
        this.provide_activation_token();
        return this._invoke(secondary ? "SecondaryActivate" : "Activate", new GLib.Variant("(ii)", coords));
    }

    context_menu(coords) {
        this._invoke("ContextMenu", new GLib.Variant("(ii)", coords));
    }

    scroll(delta, orientation) {
        this._invoke("Scroll", new GLib.Variant("(is)", [delta, orientation]));
    }

    async _invoke(method, params) {
        try {
            await this.call(this.path, this._interface, method, params);
            return !this._pending.is_cancelled();
        } catch (error) {
            if (this._pending.is_cancelled())
                return false;

            // Retry secondary activation with the Ayatana timestamp argument
            const unsupported = error.matches?.(Gio.DBusError, Gio.DBusError.UNKNOWN_METHOD);
            if (unsupported && method === "SecondaryActivate") {
                const timestamp = new GLib.Variant("(u)", [global.get_current_time()]);
                return this._invoke("XAyatanaSecondaryActivate", timestamp);
            }

            if (!unsupported && method !== "Scroll")
                console.warn(`Tray: ${method} failed on ${this.owner}: ${error.message}`);

            return false;
        }
    }

    destroy() {
        if (this._refresh_id)
            GLib.Source.remove(this._refresh_id);

        this._pending.cancel();
        this.bus.signal_unsubscribe(this._subscription);
    }
}
