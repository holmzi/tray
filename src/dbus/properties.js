import GLib from "gi://GLib";

export function property(values, name, signature) {
    const value = values[name];
    return value instanceof GLib.Variant && value.get_type_string() === signature ? value.deepUnpack() : null;
}
