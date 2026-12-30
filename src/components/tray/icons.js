import Clutter from "gi://Clutter";
import GdkPixbuf from "gi://GdkPixbuf";
import Gio from "gi://Gio";
import GLib from "gi://GLib";
import St from "gi://St";

import { property } from "../../dbus/properties.js";

const ICON_SIZE = 16;
const OVERLAY_SIZE = 8;
const MAX_ICON_BYTES = 4 * 1024 * 1024;
const MAX_PIXMAP_SIZE = 512;

// Choose the pixmap that needs the least scaling
function pixmap_icon(images, size) {
    if (images?.get_type_string() !== "a(iiay)")
        return null;

    let best = null;
    let score = Infinity;
    const count = Math.min(images.n_children(), 64);

    for (let i = 0; i < count; i++) {
        const image = images.get_child_value(i);
        const width = image.get_child_value(0).get_int32();
        const height = image.get_child_value(1).get_int32();
        if (width <= 0 || height <= 0 || width > MAX_PIXMAP_SIZE || height > MAX_PIXMAP_SIZE)
            continue;

        const bytes = image.get_child_value(2);
        if (bytes.get_size() !== width * height * 4)
            continue;

        const distance = Math.abs(Math.log(Math.max(width, height) / size));
        if (distance < score) {
            best = { width, height, bytes };
            score = distance;
        }
    }

    if (!best)
        return null;

    // Convert StatusNotifierItem pixels from ARGB to RGBA
    const { width, height, bytes } = best;
    const rgba = bytes.deepUnpack();
    for (let i = 0; i < rgba.length; i += 4) {
        const alpha = rgba[i];
        rgba[i] = rgba[i + 1];
        rgba[i + 1] = rgba[i + 2];
        rgba[i + 2] = rgba[i + 3];
        rgba[i + 3] = alpha;
    }

    return GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(rgba), GdkPixbuf.Colorspace.RGB,
        true, 8, width, height, width * 4);
}

async function find_icon(directory, name, pending) {
    const paths = name.startsWith("/") ? [name] : ["png", "svg", "xpm"].map(ext =>
        GLib.build_filenamev([directory, `${name}.${ext}`]));

    for (const path of paths) {
        const file = Gio.File.new_for_path(path);
        try {
            const info = await file.query_info_async(
                "standard::type,standard::size",
                Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT,
                pending
            );
            if (info.get_file_type() === Gio.FileType.REGULAR && info.get_size() <= MAX_ICON_BYTES)
                return new Gio.FileIcon({ file });
        } catch (error) {
            if (pending.is_cancelled() || !error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                break;
        }
    }

    return null;
}

function source(values, prefix, size) {
    const name = property(values, `${prefix}Name`, "s")?.slice(0, 4096);
    const pixmap = pixmap_icon(values[`${prefix}Pixmap`], size);
    return name || pixmap ? { name, pixmap } : null;
}

export class TrayIcon {
    constructor(item) {
        if (item.app) {
            this.actor = new St.Icon({
                gicon: item.app.get_icon() ?? new Gio.ThemedIcon({ name: "application-x-executable" }),
                icon_size: ICON_SIZE,
            });
            return;
        }

        this.actor = new St.Widget({ layout_manager: new Clutter.BinLayout() });
        this._main = new St.Icon();
        this._overlay = new St.Icon({ x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.END });

        this.actor.add_child(this._main);
        this.actor.add_child(this._overlay);
    }

    update(item, scale) {
        if (item.app)
            return;

        const attention = item.info.status === "NeedsAttention";
        if (item.values === this._values && this._scale === scale && attention === this._attention)
            return;

        this._values = item.values;
        this._scale = scale;
        this._attention = attention;

        this._pending?.cancel();
        this._pending = new Gio.Cancellable();

        const { app_icon } = item.info;
        const attention_icon = attention && source(item.values, "AttentionIcon", ICON_SIZE * scale);
        const main = attention_icon || source(item.values, "Icon", ICON_SIZE * scale);

        // Prefer the desktop icon over a symbolic icon unless an attention icon is available
        const prefer_app = !attention_icon && app_icon && main?.name?.endsWith("-symbolic");
        const fallback = app_icon ?? new Gio.ThemedIcon({ name: "image-missing" });
        this._set(this._main, prefer_app ? null : main, ICON_SIZE, fallback);

        const overlay = source(item.values, "OverlayIcon", OVERLAY_SIZE * scale);
        this._set(this._overlay, overlay, OVERLAY_SIZE, null);
    }

    _set(actor, icon, size, fallback) {
        actor.visible = !!(icon || fallback);
        if (!actor.visible) {
            actor.gicon = null;
            return;
        }

        const name = icon?.name;
        const themed = name && !name.includes("/");
        const image = icon?.pixmap ?? fallback;

        actor.icon_size = size;
        actor.fallback_gicon = image;
        actor.gicon = themed ? new Gio.ThemedIcon({ name }) : image;

        // Keep the fallback visible while the app's icon file loads
        const directory = property(this._values, "IconThemePath", "s");
        if (name?.startsWith("/") || themed && directory?.startsWith("/")) {
            const pending = this._pending;
            find_icon(directory, name, pending).then(file => {
                if (file && !pending.is_cancelled())
                    actor.gicon = file;
            });
        }
    }

    destroy() {
        this._pending?.cancel();
    }
}
