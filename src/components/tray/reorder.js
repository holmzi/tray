import Clutter from "gi://Clutter";
import St from "gi://St";

import { POPUP_ANIMATION_TIME } from "resource:///org/gnome/shell/ui/boxpointer.js";
import * as Main from "resource:///org/gnome/shell/ui/main.js";

function animate(actor, properties) {
    const duration = St.Settings.get().reducedMotion === St.ReducedMotion.REDUCE ? 0 : POPUP_ANIMATION_TIME;
    actor.ease({ ...properties, duration, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
}

function move(tiles, from, to) {
    const order = tiles.slice();
    const [tile] = order.splice(from, 1);
    order.splice(to, 0, tile);
    return order;
}

function center(button) {
    const [x, y] = button.get_transformed_position();
    const [width, height] = button.get_transformed_size();
    return { x: x + width / 2, y: y + height / 2 };
}

function reset(actor) {
    actor.remove_transition("translation-x");
    actor.remove_transition("translation-y");
    actor.translation_x = 0;
    actor.translation_y = 0;
}

export class Reorder {
    constructor(tiles, tile, gesture = null) {
        this.gesture = gesture;
        this._tiles = tiles;
        this._tile = tile;
        this._from = tiles.indexOf(tile);

        this._slots = tiles.map(({ button }) => center(button));
        this._positions = new Map(tiles.map((entry, i) => [entry, this._slots[i]]));
    }

    start(box) {
        this._box = box;
        box.add_style_class_name("tray-dragging");

        const { button, icon } = this._tile;
        reset(icon.actor);

        // Drag a copy above the popup while the button holds its place
        this._clone = new Clutter.Clone({ source: icon.actor, reactive: false });
        this._clone.set_size(icon.actor.width, icon.actor.height);
        this._clone.set_pivot_point(0.5, 0.5);
        Main.uiGroup.add_child(this._clone);

        button.opacity = 0;
        this.update();
        animate(this._clone, { scale_x: 1.15, scale_y: 1.15 });
    }

    update() {
        const pointer = this.gesture.get_centroid_abs();
        const delta = this.gesture.get_accumulated_delta_abs();
        const origin = this._slots[this._from];
        const x = origin.x + delta.get_x();
        const y = origin.y + delta.get_y();
        this._clone.set_position(x - this._clone.width / 2, y - this._clone.height / 2);

        const target = this._drop_target(pointer, x, y);
        if (target === this._target)
            return;

        this._target = target;
        const preview = move(this._tiles, this._from, target >= 0 ? target : this._from);
        preview.forEach((tile, i) => {
            if (tile === this._tile)
                return;

            const slot = this._positions.get(tile);
            animate(tile.icon.actor, {
                translation_x: this._slots[i].x - slot.x,
                translation_y: this._slots[i].y - slot.y,
            });
        });
    }

    _drop_target(pointer, x, y) {
        const [inside, local_x, local_y] = this._box.transform_stage_point(pointer.x, pointer.y);
        if (!inside || local_x < 0 || local_x > this._box.width || local_y < 0 || local_y > this._box.height)
            return -1;

        // Check the pointer against the tray but snap the icon by its center
        let target = -1;
        let distance = Infinity;
        for (const [index, slot] of this._slots.entries()) {
            const squared = (slot.x - x) ** 2 + (slot.y - y) ** 2;
            if (squared < distance) {
                distance = squared;
                target = index;
            }
        }

        return target;
    }

    finish(apply, target = this._target) {
        const order = target >= 0 ? move(this._tiles, this._from, target) : this._tiles;
        const positions = order.map(tile => {
            const { x, y } = this._positions.get(tile);
            if (this._clone && tile === this._tile)
                return { x: this._clone.x + this._clone.width / 2, y: this._clone.y + this._clone.height / 2 };
            return { x: x + tile.icon.actor.translation_x, y: y + tile.icon.actor.translation_y };
        });

        this.cancel();
        if (target >= 0 && target !== this._from)
            apply(order);

        // Animate each icon from its last screen position into its new slot
        order.forEach(({ icon }, i) => {
            icon.actor.translation_x = positions[i].x - this._slots[i].x;
            icon.actor.translation_y = positions[i].y - this._slots[i].y;
            animate(icon.actor, { translation_x: 0, translation_y: 0 });
        });
    }

    cancel() {
        this._clone?.destroy();
        this._box?.remove_style_class_name("tray-dragging");
        this._tile.button.opacity = 255;

        for (const { icon } of this._tiles)
            reset(icon.actor);
    }
}
