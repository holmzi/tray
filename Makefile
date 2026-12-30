UUID = tray@holmzi
BUILD_DIR ?= $(CURDIR)/build
ARCHIVE = $(BUILD_DIR)/$(UUID).shell-extension.zip

.PHONY: pack user-install dev clean

pack:
	mkdir -p "$(BUILD_DIR)"
	cd src && gnome-extensions pack --force --out-dir="$(BUILD_DIR)" \
		--extra-source=../metadata.json --extra-source=styles/stylesheet.css \
		--extra-source=components --extra-source=dbus --extra-source=preferences \
		--schema=../schemas/org.gnome.shell.extensions.tray.gschema.xml

user-install: pack
	gnome-extensions install --force "$(ARCHIVE)"

dev:
	python3 scripts/dev.py $(UUID)

clean:
	rm -f "$(ARCHIVE)"
