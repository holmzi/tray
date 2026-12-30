import Clutter from "gi://Clutter";
import GLib from "gi://GLib";
import Graphene from "gi://Graphene";
import St from "gi://St";

import { ensureActorVisibleInScrollView } from "resource:///org/gnome/shell/misc/animationUtils.js";
import { POPUP_ANIMATION_TIME } from "resource:///org/gnome/shell/ui/boxpointer.js";
import * as Main from "resource:///org/gnome/shell/ui/main.js";

const HOVER_DELAY = 300;
const PAGE_HALF_TIME = 100;

function clear_timer(id) {
    if (id)
        GLib.Source.remove(id);
    return 0;
}

export class TrayPopup {
    constructor(menu, settings, is_dragging) {
        this._menu = menu;
        this._is_dragging = is_dragging;
        this._settings = settings;
        this._pending_page = null;

        settings.connectObject("changed::tooltips", () => this.hide_tip(), menu.actor);
        menu.actor.add_style_class_name("tray-popup");
        menu.box.add_style_class_name("bms-popup-blur-target");
        menu.box.add_style_class_name("bms-redraw-blur-instant");

        menu.actor.track_hover = true;
        menu.actor.connect("notify::hover", () => this._sync_leave());
        menu.sourceActor.connect("notify::hover", () => this._sync_leave());

        const orientation = Clutter.Orientation.VERTICAL;
        this.grid = new St.BoxLayout({
            orientation,
            style_class: "tray-grid",
            x_align: Clutter.ActorAlign.CENTER,
        });
        this.page = new St.BoxLayout({ orientation, style_class: "tray-menu", visible: false });
        this._content = new St.BoxLayout({ orientation });
        this._content.add_child(this.grid);
        this._content.add_child(this.page);

        // Clear keyboard focus when the pointer takes over
        const pointer = new Clutter.MotionController();
        const clear_focus = () => {
            const focus = global.stage.get_key_focus();
            if (menu.isOpen && focus && this._content.contains(focus))
                menu.actor.grab_key_focus();
        };

        pointer.connect("motion", clear_focus);
        pointer.connect("leave", clear_focus);
        menu.actor.add_action_full("tray-pointer", Clutter.EventPhase.CAPTURE, pointer);

        const scroll = new St.ScrollView({ overlay_scrollbars: true, clip_to_allocation: true });
        this._scroll = scroll;
        scroll.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);
        scroll.set_child(this._content);
        menu.box.add_child(scroll);

        scroll.connect("notify::allocation", () => {
            this._viewport = scroll.get_allocation_box();
            this._frame_height = menu.actor.get_allocation_box().get_height() - this._viewport.get_height();
        });

        const reveal_focus = () => this._reveal_focus();
        menu.connect("open-state-changed", (_menu, open) => {
            if (open) {
                scroll.vadjustment.connectObject("changed", reveal_focus, this);
                global.stage.connectObject("notify::key-focus", reveal_focus, this);
            } else {
                scroll.vadjustment.disconnectObject(this);
                global.stage.disconnectObject(this);
                this._leave_id = clear_timer(this._leave_id);
                this.show_grid();
            }
        });
    }

    _sync_leave() {
        const menu = this._menu;
        this._leave_id = clear_timer(this._leave_id);
        if (!menu.isOpen || menu.actor.hover || menu.sourceActor.hover)
            return;
        if (!this._settings.get_boolean("close-on-leave"))
            return;

        // Allow time to cross the gap between the button and the popup
        this._leave_id = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, HOVER_DELAY, () => {
            this._leave_id = 0;
            if (!this._is_dragging() && this._settings.get_boolean("close-on-leave"))
                menu.close();
        });
    }

    hover(tile) {
        if (!tile.button.hover) {
            if (this._tip_tile === tile)
                this.hide_tip();
            return;
        }

        this.hide_tip();
        if (!this._menu.isOpen || !this.grid.visible || this.switching || this._is_dragging())
            return;
        if (!this._settings.get_boolean("tooltips"))
            return;

        this._tip_tile = tile;
        this._tip_id = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, HOVER_DELAY, () => {
            this._tip_id = 0;
            if (!tile.button.mapped || !tile.info.tooltip)
                return;

            this._tip = new St.Label({ style_class: "dash-label tray-tooltip", opacity: 0 });
            Main.uiGroup.add_child(this._tip);
            this.update_tip(tile);
            this._tip.ease({
                opacity: 255,
                duration: POPUP_ANIMATION_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        });
    }

    update_tip(tile) {
        if (!this._tip || this._tip_tile !== tile)
            return;

        this._tip.text = tile.info.tooltip;
        const [x] = tile.button.get_transformed_position();
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const [, , width, height] = this._tip.get_preferred_size();
        const left = Math.clamp(x + (tile.button.width - width) / 2, area.x, area.x + area.width - width);

        const [, y] = this._menu.box.get_transformed_position();
        const top = y + this._menu.box.height + 6 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._tip.set_position(Math.round(left), Math.round(Math.min(top, area.y + area.height - height)));
    }

    hide_tip() {
        this._tip_id = clear_timer(this._tip_id);
        this._tip?.destroy();
        this._tip = null;
        this._tip_tile = null;
    }

    get switching() {
        return this._pending_page !== null;
    }

    get using_keyboard() {
        const device = global.backend.get_last_input_device();
        return device?.device_type === Clutter.InputDeviceType.KEYBOARD_DEVICE;
    }

    get _can_animate() {
        const settings = St.Settings.get();
        return this._menu.isOpen && !!this._viewport && settings.enable_animations &&
            settings.reducedMotion !== St.ReducedMotion.REDUCE;
    }

    _sync_shape() {
        const { box } = this._menu;
        if (this.grid.visible && this.grid.get_n_children() === 1)
            box.add_style_class_name("tray-pill");
        else
            box.remove_style_class_name("tray-pill");

        if (box.mapped)
            box.ensure_style();
    }

    show_menu(render) {
        this._switch_page(this.page, render);
    }

    show_grid(restore_focus) {
        this._switch_page(this.grid, () => {
            this.page.destroy_all_children();
            restore_focus?.();
        });
    }

    _switch_page(actor, render) {
        this.hide_tip();

        const fading_out = this.switching;
        this._pending_page = { actor, render };

        if (!this._can_animate || (actor === this.grid && this.grid.visible)) {
            this._content.remove_transition("opacity");
            this._apply_page();
            this._content.opacity = 255;
            return;
        }

        // Let the current fade finish with the latest requested page
        if (fading_out)
            return;

        this._content.ease({
            opacity: 0,
            duration: PAGE_HALF_TIME,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                this._apply_page();
                this._content.ease({
                    opacity: 255,
                    duration: PAGE_HALF_TIME,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            },
        });
    }

    _apply_page() {
        const { actor, render } = this._pending_page;
        this._pending_page = null;

        this.grid.visible = actor === this.grid;
        this.page.visible = actor === this.page;
        this._scroll.vadjustment.value = 0;

        render();
        this.resize(PAGE_HALF_TIME);
    }

    resize(duration = POPUP_ANIMATION_TIME) {
        this._sync_shape();
        if (!this._can_animate) {
            this._reset_size();
            return;
        }

        const [, , width, natural_height] = this._content.get_preferred_size();
        const limit = this._menu.actor.get_theme_node().get_max_height();
        const height = limit < 0
            ? natural_height
            : Math.min(natural_height, Math.max(0, limit - this._frame_height));

        if (this._target?.width === width && this._target.height === height)
            return;

        const [from_width, from_height] = this._viewport.get_size();
        if (width === from_width && height === from_height) {
            this._reset_size();
            return;
        }

        // Keep the scrollbar out of the size calculation during the transition
        this._scroll.remove_transition("size");
        this._scroll.set_size(from_width, from_height);
        this._scroll.vscrollbar_policy = St.PolicyType.EXTERNAL;

        this._target = new Graphene.Size({ width, height });
        this._scroll.ease({
            size: this._target,
            duration,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this._reset_size();
                this._reveal_focus();
            },
        });
    }

    _reset_size() {
        this._scroll.remove_transition("size");
        this._target = null;
        this._scroll.set_size(-1, -1);
        this._scroll.vscrollbar_policy = St.PolicyType.AUTOMATIC;
    }

    _reveal_focus() {
        const focus = global.stage.get_key_focus();
        if (!this._target && focus?.has_allocation() && this._content.contains(focus))
            ensureActorVisibleInScrollView(this._scroll, focus);
    }
}
