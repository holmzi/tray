import Clutter from "gi://Clutter";
import GLib from "gi://GLib";
import St from "gi://St";

import { gettext as _ } from "resource:///org/gnome/shell/extensions/extension.js";
import * as PopupMenu from "resource:///org/gnome/shell/ui/popupMenu.js";

import { DBusMenu } from "../../dbus/menu.js";

export class AppMenu {
    constructor(item, popup, callbacks) {
        this.item = item;
        this.path = item.info.menu;
        this._popup = popup;
        this._callbacks = callbacks;
        this._stack = [];
    }

    open() {
        const { item } = this;

        if (item.actions) {
            const rows = item.actions.map((action, id) => ({ ...action, id, enabled: true }));
            this._show({ label: item.info.label }, rows);
            return;
        }

        this._remote = new DBusMenu(item);

        // Reload once after the current request if the menu changes mid-read
        this._remote.watch(() => {
            if (this._request)
                this._dirty = true;
            else
                this._load();
        });

        this._push(0, item.info.label || _("Back"));
    }

    // Limit submenu depth and reject cycles in the remote menu
    _push(id, label) {
        if (this._stack.some(page => page.id === id) || this._stack.length >= 16)
            return;

        this._stack.push({ id, label });
        this._load();
    }

    back() {
        if (this._stack.length <= 1) {
            this._callbacks.back();
            return;
        }

        const page = this._stack.pop();
        this._remote.close(page.id);
        this._load(page.id);
    }

    async _load(focus_id = null) {
        const page = this._stack.at(-1);
        if (!page)
            return;

        const request = this._remote.load(page.id);
        this._request = request;
        this._dirty = false;

        try {
            const items = await request;
            if (request !== this._request || this._dirty)
                return;

            if (!items.length && page.id === 0)
                this._callbacks.fallback();
            else
                this._show(page, items, focus_id);
        } catch (error) {
            if (!(error instanceof GLib.Error))
                console.error("Tray: cannot display application menu", error);
            if (request !== this._request || this._dirty)
                return;

            if (page.id === 0)
                this._callbacks.fallback();
            else
                this.back();
        } finally {
            if (request === this._request) {
                this._request = null;
                if (this._dirty)
                    this._load(focus_id);
            }
        }
    }

    _add_back(label) {
        const back = new PopupMenu.PopupMenuItem(label, { hover: false });
        back.insert_child_at_index(PopupMenu.arrowIcon(St.Side.LEFT), 0);
        back.connect("activate", () => {
            if (!this._popup.switching)
                this.back();
        });
        this._popup.page.add_child(back);
    }

    _show(page, items, focus_id) {
        if (this._page !== page) {
            this._popup.show_menu(() => this._render(page, items, focus_id));
            return;
        }

        this._render(page, items, focus_id);
        this._popup.resize();
    }

    _matches_rows(items) {
        return this._rows.length === items.length && items.every(({ id, submenu, separator }, i) => {
            const row = this._rows[i];
            return row.id === id && row.submenu === submenu && row.separator === separator;
        });
    }

    _render(page, items, focus_id) {
        const box = this._popup.page;
        const previous = global.stage.get_key_focus();
        const same_page = this._page === page;
        const on_back = same_page && previous === box.get_first_child();
        if (same_page)
            focus_id ??= this._rows.find(row => row.actor === previous)?.id;

        // Reuse menu rows when only their labels, icons or states changed
        if (!same_page || !this._matches_rows(items)) {
            box.destroy_all_children();
            this._page = page;
            this._add_back(page.label);
            this._rows = items.map(item => this._create_row(item));
        }

        // Restore the selected item or focus the first enabled action
        let focus;
        for (const [i, item] of items.entries()) {
            const row = this._rows[i];
            this._update_row(row, item);
            if (item.enabled && (!focus || item.id === focus_id))
                focus = row.actor;
        }

        if (this._popup.using_keyboard && (!same_page || on_back || focus_id !== undefined))
            (on_back || !focus ? box.get_first_child() : focus).grab_key_focus();
    }

    _update_row(row, item) {
        const { actor } = row;
        actor.label.text = item.label ?? "";
        actor.setSensitive(item.enabled);

        const { Ornament } = PopupMenu;
        if (item.type === "checkmark")
            actor.setOrnament(item.checked ? Ornament.CHECK : Ornament.NONE);
        else if (item.type === "radio")
            actor.setOrnament(item.checked ? Ornament.DOT : Ornament.NO_DOT);
        else
            actor.setOrnament(Ornament.HIDDEN);

        if (item.icon && !row.icon) {
            row.icon = new St.Icon({ style_class: "popup-menu-icon" });
            actor.insert_child_below(row.icon, actor.label);
        }

        if (row.icon) {
            row.icon.gicon = item.icon;
            row.icon.visible = !!item.icon;
        }
    }

    _create_row({ id, submenu, separator, activate }) {
        if (separator)
            this._popup.page.add_child(new PopupMenu.PopupSeparatorMenuItem());

        const row = new PopupMenu.PopupMenuItem("", { hover: false });
        row.label.x_expand = true;

        const select = () => {
            if (this._popup.switching)
                return;

            if (activate) {
                activate();
            } else if (this._page !== this._stack.at(-1)) {
                return;
            } else if (submenu) {
                this._push(id, row.label.text || _("Back"));
                return;
            } else {
                this._remote.activate(id);
            }

            this._callbacks.activated();
        };
        row.connect("activate", select);

        if (submenu) {
            row.add_child(PopupMenu.arrowIcon(St.Side.RIGHT));
            const key = new Clutter.KeyController();
            key.connect("key-press", () => {
                if (key.get_key()[1] !== Clutter.KEY_Right)
                    return Clutter.EVENT_PROPAGATE;

                select();
                return Clutter.EVENT_STOP;
            });
            row.add_action(key);
        }

        this._popup.page.add_child(row);
        return { id, submenu, separator, actor: row };
    }

    destroy() {
        this._request = null;
        this._stack.length = 0;
        this._remote?.destroy();
    }
}
