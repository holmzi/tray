import Clutter from "gi://Clutter";
import St from "gi://St";

import { ordered_tiles, saved_order } from "./order.js";
import { Reorder } from "./reorder.js";

export class IconGrid {
    constructor(popup, settings) {
        this._popup = popup;
        this._settings = settings;
        this._available = [];
        this._tiles = [];

        settings.connectObject(
            "changed::remember-order", () => this._read_order(),
            "changed::icon-order", () => this._read_order(),
            "changed::icons-per-row", () => {
                this._columns = settings.get_int("icons-per-row");
                this._layout(this._tiles);
            },
            popup.grid
        );

        this._columns = settings.get_int("icons-per-row");
        this._read_order();
    }

    get dragging() {
        return !!this._drag;
    }

    get focused_tile() {
        const focus = global.stage.get_key_focus();
        return this._tiles.find(tile => tile.button === focus);
    }

    _read_order() {
        const ids = this._settings.get_boolean("remember-order")
            ? this._settings.get_strv("icon-order")
            : [];
        if (ids.length === this._order?.length && ids.every((id, i) => id === this._order[i]))
            return;

        this._order = ids;
        this._session_order = new WeakMap();
        this.update(this._available);
    }

    _save_order(tiles) {
        this._layout(tiles);
        this._session_order = new WeakMap(tiles.map((tile, i) => [tile, i]));
        this._order = saved_order(tiles, this._order);

        if (
            this._settings.get_boolean("remember-order") &&
            !this._settings.set_strv("icon-order", this._order)
        )
            console.warn("Tray: cannot save the icon order");
    }

    update(available) {
        this._available = available;
        const tiles = ordered_tiles(available, this._order, this._session_order);
        if (tiles.length !== this._tiles.length || tiles.some((tile, i) => tile !== this._tiles[i]))
            this._layout(tiles);
    }

    _layout(tiles) {
        this.cancel_drag();
        this._popup.hide_tip();

        const focus = this.focused_tile;
        const index = this._tiles.indexOf(focus);
        const grid = this._popup.grid;
        const rows = grid.get_children();
        const visible = new Set(tiles);

        for (const tile of this._tiles) {
            if (!visible.has(tile))
                tile.button.get_parent().remove_child(tile.button);
        }

        // Move existing buttons between rows without rebuilding their icons
        this._tiles = tiles;
        tiles.forEach(({ button }, i) => {
            const line = Math.floor(i / this._columns);
            const column = i % this._columns;

            if (!rows[line]) {
                rows[line] = new St.BoxLayout({ style_class: "tray-row" });
                grid.add_child(rows[line]);
            }

            const row = rows[line];
            const parent = button.get_parent();
            if (parent !== row) {
                parent?.remove_child(button);
                row.insert_child_at_index(button, column);
            } else if (row.get_child_at_index(column) !== button) {
                row.set_child_at_index(button, column);
            }
        });

        for (const row of rows.slice(Math.ceil(tiles.length / this._columns)))
            row.destroy();

        if (grid.visible)
            this._popup.resize();

        // Keep focus on the same icon or its nearest neighbor after removal
        if (focus && grid.mapped) {
            const next = visible.has(focus) ? focus : tiles[Math.min(index, tiles.length - 1)];
            next?.button.grab_key_focus();
        }
    }

    navigate(tile, key, reorder) {
        const i = this._tiles.indexOf(tile);
        const step = tile.button.get_text_direction() === Clutter.TextDirection.RTL ? -1 : 1;
        const next = {
            [Clutter.KEY_Left]: i - step,
            [Clutter.KEY_Right]: i + step,
            [Clutter.KEY_Up]: i - this._columns,
            [Clutter.KEY_Down]: i + this._columns,
            [Clutter.KEY_Home]: 0,
            [Clutter.KEY_End]: this._tiles.length - 1,
        }[key];

        if (next === undefined)
            return Clutter.EVENT_PROPAGATE;

        if (this._tiles[next] && reorder)
            new Reorder(this._tiles, tile).finish(order => this._save_order(order), next);
        else
            this._tiles[next]?.button.grab_key_focus();

        return Clutter.EVENT_STOP;
    }

    attach_drag(tile, menu, on_start) {
        const gesture = new Clutter.PanGesture({
            required_button: Clutter.BUTTON_PRIMARY,
            begin_threshold: 8,
            max_n_points: 1,
        });

        gesture.connect("recognize", () => {
            if (this._drag || this._popup.switching || this._tiles.length < 2 || !menu.isOpen)
                return;

            on_start();
            menu.actor.grab_key_focus();
            this._popup.hide_tip();

            this._drag = new Reorder(this._tiles, tile, gesture);
            this._drag.start(menu.box);
        });

        gesture.connect("pan-update", () => {
            if (this._drag?.gesture === gesture)
                this._drag.update();
        });

        gesture.connect("end", () => this._finish_drag(gesture));
        gesture.connect("cancel", () => this._finish_drag(gesture, -1));
        tile.button.add_action(gesture);
    }

    _finish_drag(gesture, target) {
        const drag = this._drag;
        if (drag?.gesture !== gesture)
            return;

        this._drag = null;
        drag.finish(order => this._save_order(order), target);
    }

    cancel_drag() {
        this._drag?.cancel();
        this._drag = null;
    }
}
