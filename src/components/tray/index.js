import Clutter from "gi://Clutter";
import St from "gi://St";

import { gettext as _ } from "resource:///org/gnome/shell/extensions/extension.js";

import { TrayPopup } from "../popup/index.js";
import { AppMenu } from "../popup/menu.js";
import { IconGrid } from "./grid.js";
import { TrayIcon } from "./icons.js";
import { visible_tiles } from "./order.js";
import { create_button, mount_button } from "./panel.js";

const CLICK_KEYS = [null, "left-click", "middle-click", "right-click"];

function center(actor) {
    const [x, y] = actor.get_transformed_position();
    const [width, height] = actor.get_transformed_size();
    return [Math.round(x + width / 2), Math.round(y + height / 2)];
}

export class Tray {
    constructor(settings) {
        this._settings = settings;
        this._tiles = new Map();
    }

    mount(role) {
        this._theme = St.ThemeContext.get_for_stage(global.stage);

        const { button, dot } = create_button();
        this.button = button;
        this._dot = dot;
        this._menu = button.menu;

        this._popup = new TrayPopup(this._menu, this._settings, () => this._grid.dragging);
        this._grid = new IconGrid(this._popup, this._settings);

        this._menu.connect("open-state-changed", (_menu, open) => {
            if (!open) {
                this._activation = null;
                this._grid.cancel_drag();
                this._show_grid(false);
            }
        });

        const keys = new Clutter.KeyController();
        keys.connect("key-press", () => this._key_press(keys));
        this._menu.actor.add_action_full("tray-navigation", Clutter.EventPhase.CAPTURE, keys);

        mount_button(button, role, this._settings);
        this._theme.connectObject("notify::scale-factor", () => this._refresh_icons(), button);
        this._settings.connectObject("changed::show-attention", () => this._refresh_icons(), button);
        this._sync();
    }

    _refresh_icons() {
        this._grid.cancel_drag();
        for (const tile of this._tiles.values())
            this._update_tile(tile);

        this._sync();
    }

    update(item) {
        let tile = this._tiles.get(item);
        if (!tile) {
            tile = this._create_tile(item);
            this._tiles.set(item, tile);
        }

        const previous = tile.info;
        const { info } = item;
        tile.info = info;
        this._update_tile(tile);

        if (previous?.tooltip !== info.tooltip)
            this._popup.update_tip(tile);
        if (this._app_menu?.item === item && this._app_menu.path !== info.menu)
            this._show_grid();

        // Skip grid updates when only the icon or tooltip changed
        if (
            !previous ||
            previous.id !== info.id ||
            previous.app_id !== info.app_id ||
            previous.status !== info.status
        )
            this._sync();
    }

    _update_tile({ item, info, icon, button }) {
        icon.update(item, this._theme.scale_factor);

        const label = info.label || _("Application");
        const urgent = this._settings.get_boolean("show-attention") && info.status === "NeedsAttention";
        button.accessible_name = urgent ? _("%s needs attention").format(label) : label;

        if (urgent)
            button.add_style_pseudo_class("attention");
        else
            button.remove_style_pseudo_class("attention");
    }

    remove(item) {
        const tile = this._tiles.get(item);
        if (!tile)
            return;

        this._tiles.delete(item);
        this._sync();
        tile.button.destroy();
    }

    _create_tile(item) {
        const icon = new TrayIcon(item);
        const button = new St.Button({
            style_class: "icon-button tray-icon",
            child: icon.actor,
            can_focus: true,
            track_hover: true,
            button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.MIDDLE | St.ButtonMask.SECONDARY,
        });

        const tile = { item, icon, button };
        button.connect("destroy", () => icon.destroy());
        button.connect("clicked", (_actor, number) => {
            this._menu.actor.grab_key_focus();
            this._act(tile, this._settings.get_string(CLICK_KEYS[number] ?? "left-click"));
        });
        button.connect("notify::hover", () => this._popup.hover(tile));

        if (item.scroll)
            this._attach_scroll(tile);

        this._grid.attach_drag(tile, this._menu, () => {
            this._activation = null;
            this._show_grid(false);
        });

        return tile;
    }

    _attach_scroll({ button, item }) {
        const flags = Clutter.ScrollControllerFlags;
        const wheel = new Clutter.ScrollController({
            flags: flags.SCROLL_HORIZONTAL | flags.SCROLL_VERTICAL | flags.DISCRETE,
        });

        wheel.connect("scroll", (_controller, _sprite, _source, dx, dy) => {
            const mode = this._settings.get_string("scrolling");
            if (mode === "none" || this._grid.dragging || this._popup.switching || !(dx || dy))
                return;

            // Send one wheel notch as 120 units in the app's scroll direction
            const delta = Math.round((dy || dx) * (mode === "reverse" ? 120 : -120));
            item.scroll(delta, dy ? "vertical" : "horizontal");
        });
        button.add_action(wheel);
    }

    _sync() {
        const tiles = visible_tiles(this._tiles.values());
        if (this._app_menu && !tiles.some(tile => tile.item === this._app_menu.item))
            this._show_grid(false);

        this._grid.update(tiles);

        this._dot.visible = this._settings.get_boolean("show-attention") &&
            tiles.some(tile => tile.info.status === "NeedsAttention");
        this.button.accessible_name = this._dot.visible
            ? _("System Tray, an app needs attention")
            : _("System Tray");
        this.button.container.visible = tiles.length > 0;
    }

    _key_press(controller) {
        const [, key] = controller.get_key();

        if (this._grid.dragging) {
            if (key === Clutter.KEY_Escape)
                this._grid.cancel_drag();
            return Clutter.EVENT_STOP;
        }

        if (this._popup.switching)
            return key === Clutter.KEY_Escape ? Clutter.EVENT_PROPAGATE : Clutter.EVENT_STOP;

        if (this._app_menu && (key === Clutter.KEY_Left || key === Clutter.KEY_BackSpace)) {
            this._app_menu.back();
            return Clutter.EVENT_STOP;
        }

        const tile = this._grid.focused_tile;
        if (!tile)
            return Clutter.EVENT_PROPAGATE;

        const [, mods] = controller.get_state();
        const shift = mods & Clutter.ModifierType.SHIFT_MASK;

        if (key === Clutter.KEY_Menu || shift && key === Clutter.KEY_F10)
            this._act(tile, "menu");
        else if ([Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(key))
            this._act(tile, shift ? "secondary" : "activate");
        else
            return this._grid.navigate(tile, key, mods & Clutter.ModifierType.CONTROL_MASK);

        return Clutter.EVENT_STOP;
    }

    async _act(tile, action) {
        if (action === "none" || !this._menu.isOpen || !tile.button.mapped)
            return;
        if (this._grid.dragging || this._popup.switching)
            return;

        this._popup.hide_tip();
        this._show_grid(false);
        this._activation = null;

        const { item } = tile;
        if (action === "menu" || action === "activate" && item.info.menu_only) {
            this._open_menu(tile);
            return;
        }

        const activation = Symbol();
        this._activation = activation;
        const success = await item.activate(action === "secondary", center(tile.button));

        // Ignore late replies after the tray closes or another action starts
        if (this._activation !== activation || !this._tiles.has(item) || !tile.button.mapped)
            return;

        if (!success && item.info.menu)
            this._open_menu(tile);
        else
            this._after_activation();
    }

    _after_activation() {
        if (this._settings.get_boolean("close-after-activation"))
            this._menu.close();
        else
            this._show_grid();
    }

    _open_menu({ item, button }) {
        const coords = center(button);
        const fallback = () => {
            this._menu.close();
            item.context_menu(coords);
        };

        if (!item.info.menu && !item.actions) {
            fallback();
            return;
        }

        this._app_menu = new AppMenu(item, this._popup, {
            back: () => this._show_grid(),
            activated: () => this._after_activation(),
            fallback,
        });
        this._app_menu.open();
    }

    _show_grid(restore_focus = true) {
        if (!this._app_menu)
            return;

        const { item } = this._app_menu;
        this._app_menu.destroy();
        this._app_menu = null;

        if (!this._menu.isOpen)
            return;

        this._popup.show_grid(() => {
            const tile = this._tiles.get(item);
            if (restore_focus && this._popup.using_keyboard && tile?.button.mapped)
                tile.button.grab_key_focus();
            else
                this._menu.actor.grab_key_focus();
        });
    }

    destroy() {
        this._menu?.close({ animate: false });

        for (const { button } of this._tiles.values())
            button.destroy();

        this._tiles.clear();
        this.button?.destroy();
    }
}
