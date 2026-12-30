const MAX_SAVED_ICONS = 256;

// Hide a background app while its desktop ID has an active indicator
export function visible_tiles(tiles) {
    const active = [...tiles].filter(tile => tile.info.status !== "Passive");
    const indicators = new Set(active.map(tile => tile.info.app_id));

    return active.filter(tile => !tile.item.app || !indicators.has(tile.info.id));
}

export function saved_order(tiles, previous) {
    const ids = tiles.map(tile => tile.info.id).filter(Boolean);
    const visible = new Set(ids);

    // Keep positions for apps that are not running
    return ids.concat(previous.filter(id => !visible.has(id))).slice(0, MAX_SAVED_ICONS);
}

export function ordered_tiles(tiles, order, session) {
    const position = tile => session.get(tile) ?? Number.MAX_SAFE_INTEGER;
    const available = tiles.toSorted((a, b) => position(a) - position(b));
    const remaining = new Set(available);

    // Match each saved occurrence to one icon in session order
    const groups = Map.groupBy(available, tile => tile.info.id);
    const ordered = [];

    for (const id of order) {
        const tile = groups.get(id)?.shift();
        if (tile) {
            ordered.push(tile);
            remaining.delete(tile);
        }
    }

    return ordered.concat([...remaining]);
}
