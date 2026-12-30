#!/usr/bin/env python3

import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from zipfile import BadZipFile, ZipFile

ROOT = Path(__file__).resolve().parents[1]
UUID = sys.argv[1]

def log(message):
    print(f"[tray] {message}", file=sys.stderr, flush=True)

def prerequisites():
    commands = (
        "dbus-run-session", "gnome-shell", "gnome-extensions",
        "gsettings", "glib-compile-schemas"
    )
    missing = [name for name in commands if not shutil.which(name)]

    if not os.access("/usr/libexec/mutter-devkit", os.X_OK):
        missing.append("mutter-devkit")

    if missing:
        raise SystemExit(f"Missing: {', '.join(missing)}")

    if not os.environ.get("WAYLAND_DISPLAY") or not os.environ.get("XDG_RUNTIME_DIR"):
        raise SystemExit("Run dev from a terminal in your Wayland session.")

def profile(directory):
    # Keep the host Wayland and PipeWire connections
    env = os.environ.copy()
    runtime = Path(env["XDG_RUNTIME_DIR"])
    env["WAYLAND_DISPLAY"] = str(runtime / env["WAYLAND_DISPLAY"])
    env.setdefault("PIPEWIRE_RUNTIME_DIR", str(runtime))

    for key in (
        "DBUS_SESSION_BUS_ADDRESS", "DBUS_STARTER_ADDRESS", "DBUS_STARTER_BUS_TYPE",
        "DISPLAY", "WAYLAND_SOCKET", "GSETTINGS_SCHEMA_DIR", "XDG_ACTIVATION_TOKEN"
    ):
        env.pop(key, None)

    # Give the preview its own home and settings
    for key in (
        "HOME", "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME",
        "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"
    ):
        path = directory / key.lower()
        path.mkdir(mode=0o700)
        env[key] = str(path)

    env["GSETTINGS_BACKEND"] = "keyfile"
    env["SHELL_DEBUG"] = "backtrace-warnings"

    for key, value in (
        ("enabled-extensions", repr([UUID])),
        ("disable-user-extensions", "false"),
        ("welcome-dialog-last-shown-version", "'51'")
    ):
        subprocess.run(
            ["gsettings", "set", "org.gnome.shell", key, value],
            env=env, check=True, timeout=5
        )

    return env

def snapshot():
    paths = [ROOT / "metadata.json", ROOT / "Makefile"]
    paths.extend((ROOT / "src").rglob("*.js"))
    paths.extend((ROOT / "src/styles").glob("*.css"))
    paths.extend((ROOT / "schemas").glob("*.gschema.xml"))

    # Detect files replaced by the editor as well as in-place edits
    result = {}
    for path in paths:
        try:
            info = path.stat()
            result[path] = (info.st_ino, info.st_mtime_ns, info.st_size)
        except FileNotFoundError:
            result[path] = None

    return result

def stage(directory):
    subprocess.run(["make", "pack", f"BUILD_DIR={directory}"], cwd=ROOT, check=True, timeout=15)

    target = directory / "next"
    if target.exists():
        shutil.rmtree(target)

    with ZipFile(directory / f"{UUID}.shell-extension.zip") as archive:
        archive.extractall(target)

    subprocess.run(["glib-compile-schemas", "--strict", target / "schemas"], check=True, timeout=10)
    return target

def stop(process):
    if process is None:
        return

    # Give the preview process group two seconds to exit
    try:
        os.killpg(process.pid, signal.SIGTERM)
        deadline = time.monotonic() + 2

        while time.monotonic() < deadline:
            process.poll()
            os.killpg(process.pid, 0)
            time.sleep(0.05)

        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass

    process.wait()

def watch(directory, env):
    extension = Path(env["XDG_DATA_HOME"]) / "gnome-shell/extensions" / UUID
    extension.parent.mkdir(parents=True)
    process = None
    files = snapshot()
    pending = time.monotonic()

    log("Save to reload; Ctrl+C to stop.")
    log(f"Preview home: {env['HOME']}")

    try:
        while True:
            current = snapshot()
            if current != files:
                files = current
                pending = time.monotonic() + 0.25  # Group nearby saves into one reload

            if pending is not None and time.monotonic() >= pending:
                pending = None
                try:
                    staged = stage(directory)
                except (OSError, BadZipFile, subprocess.SubprocessError) as error:
                    log(f"Cannot load changes: {error}. Waiting for the next save.")
                    continue

                # Replace the preview with the newly built extension
                stop(process)
                process = None
                if extension.exists():
                    shutil.rmtree(extension)

                staged.rename(extension)
                marker = Path(env["XDG_RUNTIME_DIR"]) / "gnome-shell-disable-extensions"
                marker.unlink(missing_ok=True)

                log("Starting GNOME Shell DevKit...")
                process = subprocess.Popen(
                    ["dbus-run-session", "--", "gnome-shell", "--devkit", "--wayland", "--no-x11"],
                    env=env, cwd=env["HOME"], start_new_session=True
                )

            if process is not None and process.poll() is not None:
                if process.returncode == 0 and pending is None:
                    return

                log(f"DevKit exited ({process.returncode}). Save a file to retry.")
                stop(process)
                process = None

            time.sleep(0.15)
    finally:
        stop(process)

def interrupt(signum, frame):
    raise KeyboardInterrupt

def main():
    prerequisites()
    signal.signal(signal.SIGTERM, interrupt)
    signal.signal(signal.SIGHUP, interrupt)

    try:
        with tempfile.TemporaryDirectory(prefix="tray-", dir=os.environ["XDG_RUNTIME_DIR"]) as path:
            directory = Path(path)
            watch(directory, profile(directory))
    except KeyboardInterrupt:
        log("Stopped.")
    except (OSError, subprocess.SubprocessError) as error:
        raise SystemExit(f"Tray dev: {error}") from error

if __name__ == "__main__":
    main()
