import Gio from "gi://Gio";
import GLib from "gi://GLib";

const PATH = "/StatusNotifierWatcher";
const MAX_ITEMS = 256;
const MAX_LIST_BYTES = 256 * 1024;

function watcher_xml(name) {
    return `<node>
        <interface name="${name}">
            <method name="RegisterStatusNotifierItem"><arg type="s" direction="in"/></method>
            <method name="RegisterStatusNotifierHost"><arg type="s" direction="in"/></method>
            <property name="RegisteredStatusNotifierItems" type="as" access="read"/>
            <property name="IsStatusNotifierHostRegistered" type="b" access="read"/>
            <property name="ProtocolVersion" type="i" access="read"/>
            <signal name="StatusNotifierItemRegistered"><arg type="s"/></signal>
            <signal name="StatusNotifierItemUnregistered"><arg type="s"/></signal>
            <signal name="StatusNotifierHostRegistered"/>
            <signal name="StatusNotifierHostUnregistered"/>
        </interface>
    </node>`;
}

// Accept a bus name, an object path or both in a registration
function parse_service(service, sender = null) {
    const slash = service.indexOf("/");
    let name = service;
    let path = "/StatusNotifierItem";

    if (slash >= 0) {
        name = slash === 0 ? sender : service.slice(0, slash);
        path = service.slice(slash);
    }

    if (!name || !Gio.dbus_is_name(name) || path.length > 1024 || !GLib.Variant.is_object_path(path))
        return null;

    return { name, path, key: name + path };
}

export class Watcher {
    constructor(service, namespace) {
        this._service = service;
        this._bus = service.bus;
        this._namespace = namespace;
        this._name = `${namespace}.StatusNotifierWatcher`;

        const host_id = this._bus.get_unique_name().slice(1).replaceAll(".", "-");
        this._host = `${namespace}.StatusNotifierHost-${host_id}`;
        this._entries = new Map();
    }

    start() {
        this._export = Gio.DBusExportedObject.wrapJSObject(watcher_xml(this._name), this);
        this._export.export(this._bus, PATH);

        this._host_id = this._bus.own_name(this._host, Gio.BusNameOwnerFlags.DO_NOT_QUEUE, null, null);
        this._watch_id = this._bus.watch_name(this._name, Gio.BusNameWatcherFlags.NONE,
            (_bus, _name, owner) => this._owner_changed(owner), () => this._detach());
        this._owner_id = this._bus.own_name(this._name, Gio.BusNameOwnerFlags.NONE, null, null);
    }

    get RegisteredStatusNotifierItems() {
        return Array.from(this._entries.values()).filter(entry => entry.item).map(entry => entry.key);
    }

    get IsStatusNotifierHostRegistered() {
        return true;
    }

    get ProtocolVersion() {
        return 0;
    }

    RegisterStatusNotifierHostAsync([name], invocation) {
        if (!Gio.dbus_is_name(name)) {
            invocation.return_dbus_error("org.freedesktop.DBus.Error.InvalidArgs", "Invalid host name");
            return;
        }

        invocation.return_value(null);
        this._export.emit_signal("StatusNotifierHostRegistered", null);
    }

    RegisterStatusNotifierItemAsync([service], invocation) {
        const sender = invocation.get_sender();
        const address = parse_service(service, sender);
        if (!address || !this._register(address, sender)) {
            invocation.return_dbus_error("org.freedesktop.DBus.Error.InvalidArgs",
                "Invalid or excessive tray registrations");
            return;
        }

        invocation.return_value(null);
    }

    _owner_changed(owner) {
        this._detach();
        this._local = owner === this._bus.get_unique_name();
        const pending = new Gio.Cancellable();
        this._pending = pending;

        if (this._local) {
            this._export.emit_signal("StatusNotifierHostRegistered", null);
            this._discover(pending);
            return;
        }

        // Follow the existing watcher while another process owns the name
        this._subscription = this._bus.signal_subscribe(owner, this._name, null, PATH, null,
            Gio.DBusSignalFlags.NONE, (_bus, _sender, _path, _iface, signal) => {
                if (!pending.is_cancelled() && signal.startsWith("StatusNotifierItem"))
                    this._sync(owner);
            });

        const params = new GLib.Variant("(s)", [this._host]);
        this._bus.call(
            owner, PATH, this._name, "RegisterStatusNotifierHost", params,
            null, Gio.DBusCallFlags.NO_AUTO_START, 3000, pending
        ).catch(error => {
            if (
                !pending.is_cancelled() &&
                !error.matches?.(Gio.DBusError, Gio.DBusError.NOT_SUPPORTED) &&
                !error.matches?.(Gio.DBusError, Gio.DBusError.UNKNOWN_METHOD)
            )
                console.warn(`Tray: host registration failed: ${error.message}`);
        });

        this._sync(owner);
    }

    _call_bus(method, params, type, pending) {
        return this._bus.call("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus",
            method, params, new GLib.VariantType(type), Gio.DBusCallFlags.NONE, 3000, pending);
    }

    // Find indicators that started before the watcher
    async _discover(pending) {
        try {
            const reply = await this._call_bus("ListNames", null, "(as)", pending);
            if (pending.is_cancelled())
                return;

            const [names] = reply.deepUnpack();
            for (const name of names) {
                if (name.startsWith(`${this._namespace}.StatusNotifierItem-`))
                    this._register(parse_service(name));
            }
        } catch (error) {
            if (!pending.is_cancelled())
                console.warn(`Tray: cannot list existing indicators: ${error.message}`);
        }
    }

    async _sync(owner) {
        const pending = this._pending;
        if (this._reading) {
            this._dirty = true;
            return;
        }

        this._reading = true;
        try {
            const reply = await this._bus.call(owner, PATH, "org.freedesktop.DBus.Properties", "Get",
                new GLib.Variant("(ss)", [this._name, "RegisteredStatusNotifierItems"]),
                new GLib.VariantType("(v)"), Gio.DBusCallFlags.NO_AUTO_START, 3000, pending);
            if (pending.is_cancelled() || reply.get_size() > MAX_LIST_BYTES)
                return;

            const [list] = reply.deepUnpack();
            if (list.get_type_string() === "as")
                this._sync_items(list.deepUnpack());
        } catch (error) {
            if (!pending.is_cancelled())
                console.warn(`Tray: cannot read ${this._name}: ${error.message}`);
        } finally {
            if (!pending.is_cancelled()) {
                this._reading = false;

                // Read the list again if it changed during the request
                if (this._dirty) {
                    this._dirty = false;
                    this._sync(owner);
                }
            }
        }
    }

    _sync_items(services) {
        const stale = new Map(this._entries);
        const added = new Map();

        for (const service of services) {
            const address = parse_service(service);
            if (!address)
                continue;

            if (this._entries.has(address.key))
                stale.delete(address.key);
            else if (added.size < MAX_ITEMS)
                added.set(address.key, address);
        }

        for (const entry of stale.values())
            this._remove(entry);

        for (const address of added.values()) {
            if (!this._register(address))
                break;
        }
    }

    async _same_process(sender, owner, pending) {
        const pid = name => this._call_bus("GetConnectionUnixProcessID",
            new GLib.Variant("(s)", [name]), "(u)", pending);

        try {
            const [client, service] = await Promise.all([pid(sender), pid(owner)]);
            return client.equal(service);
        } catch (error) {
            if (!pending.is_cancelled() && !error.matches?.(Gio.DBusError, Gio.DBusError.NAME_HAS_NO_OWNER))
                console.warn(`Tray: cannot verify indicator owner: ${error.message}`);
            return false;
        }
    }

    _register(address, sender = null) {
        const existing = this._entries.get(address.key);
        if (existing) {
            if (existing.item?.owner === sender)
                existing.item.refresh();
            return true;
        }

        if (this._entries.size >= MAX_ITEMS)
            return false;

        this._entries.set(address.key, address);
        address.watch = this._bus.watch_name(address.name, Gio.BusNameWatcherFlags.NONE,
            (_bus, _name, owner) => this._item_appeared(address, sender, owner),
            () => this._remove(address));
        return true;
    }

    async _item_appeared(entry, sender, owner) {
        // Allow a second connection only when the same process owns both
        if (sender && sender !== owner) {
            const pending = new Gio.Cancellable();
            entry.pending = pending;

            const allowed = await this._same_process(sender, owner, pending);
            if (pending.is_cancelled())
                return;

            entry.pending = null;
            if (!allowed) {
                this._remove(entry);
                return;
            }
        }

        entry.item = this._service.acquire(owner, entry.path, this._namespace);
        this._announce(entry.key, true);
    }

    _remove(entry) {
        this._entries.delete(entry.key);
        entry.pending?.cancel();
        this._bus.unwatch_name(entry.watch);

        if (entry.item) {
            this._service.release(entry.item);
            this._announce(entry.key, false);
        }
    }

    _announce(key, added) {
        if (!this._local)
            return;

        const signal = added ? "StatusNotifierItemRegistered" : "StatusNotifierItemUnregistered";
        this._export.emit_signal(signal, new GLib.Variant("(s)", [key]));

        const items = new GLib.Variant("as", this.RegisteredStatusNotifierItems);
        this._export.emit_property_changed("RegisteredStatusNotifierItems", items);
    }

    _detach() {
        this._pending?.cancel();
        this._reading = false;
        this._dirty = false;
        this._local = false;

        if (this._subscription) {
            this._bus.signal_unsubscribe(this._subscription);
            this._subscription = 0;
            for (const entry of this._entries.values())
                this._remove(entry);
        }
    }

    destroy() {
        if (this._local)
            this._export.emit_signal("StatusNotifierHostUnregistered", null);

        this._detach();
        if (this._watch_id)
            this._bus.unwatch_name(this._watch_id);
        if (this._owner_id)
            this._bus.unown_name(this._owner_id);
        if (this._host_id)
            this._bus.unown_name(this._host_id);

        this._export?.unexport();
        for (const entry of this._entries.values())
            this._remove(entry);
    }
}
