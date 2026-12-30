import { Extension } from "resource:///org/gnome/shell/extensions/extension.js";
import * as Main from "resource:///org/gnome/shell/ui/main.js";

import { BackgroundApps } from "./components/background.js";
import { Tray } from "./components/tray/index.js";
import { TrayService } from "./dbus/service.js";

export default class TrayExtension extends Extension {
    enable() {
        try {
            this._tray = new Tray(this.getSettings());
            this._tray.mount(this.uuid);

            // Release the tray when Shell tears down the panel
            Main.uiGroup.connectObject("destroy", () => this.disable(), this._tray.button);

            this._background_apps = new BackgroundApps(this._tray);
            this._background_apps.start();

            this._service = new TrayService(this._tray);
            this._service.start();
        } catch (error) {
            // Clean up any components that already started
            this.disable();
            throw error;
        }
    }

    disable() {
        this._background_apps?.destroy();
        this._background_apps = null;

        this._tray?.destroy();
        this._tray = null;

        this._service?.destroy();
        this._service = null;
    }
}
