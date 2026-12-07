# Choopa Chat
#   make            list the targets
#   make deps       install the build dependencies (Node.js 20+ and npm needed)
#   make run        start from source
#   make test       run the tests (hidden screen, silent; about 3 minutes)
#   make linux      build the AppImage into dist/
#   make windows    build the Windows installer and portable exe into dist/
#   make dist       both
#   make install    build the AppImage and add it to the app menu (this user only)
#                   LAUNCHER=cmd starts it through cmd, e.g. LAUNCHER=mullvad-exclude
#   make uninstall  remove what `make install` added (settings and messages are kept)

APP      := ChoopaChat
VERSION  := $(shell node -p "require('./package.json').version")
APPIMAGE := dist/$(APP)-$(VERSION).AppImage
PREFIX   ?= $(HOME)/Applications
DATA     ?= $(HOME)/.local/share
ICONS    := $(DATA)/icons/hicolor
LAUNCHER ?=

.PHONY: help deps run test test-visible linux windows dist install uninstall vendor clean

help:
	@sed -n 's/^#   //p' Makefile

node_modules: package.json package-lock.json
	@npm ci
	@touch node_modules

deps: node_modules

run: node_modules
	npm start

test: node_modules
	tests/run.sh

test-visible: node_modules
	CHOOPA_TESTS_VISIBLE=1 tests/run.sh

linux: node_modules
	npx electron-builder --linux AppImage

windows: node_modules
	npx electron-builder --win nsis portable --x64

dist: node_modules
	npx electron-builder --linux AppImage --win nsis portable --x64

# The AppImage replaces itself when the host sends out an update, so it lives
# in a folder this user can write to. An existing menu entry is left as it is.
install: linux
	mkdir -p $(PREFIX) $(DATA)/applications $(ICONS)/scalable/apps
	cp $(APPIMAGE) $(PREFIX)/.$(APP).AppImage.new
	chmod +x $(PREFIX)/.$(APP).AppImage.new
	mv -f $(PREFIX)/.$(APP).AppImage.new $(PREFIX)/$(APP).AppImage
	cp build/icon.svg $(ICONS)/scalable/apps/choopa-chat.svg
	for s in 16 24 32 48 64 128 256 512; do \
	  mkdir -p $(ICONS)/$${s}x$${s}/apps; \
	  if command -v rsvg-convert >/dev/null; then rsvg-convert -w $$s -h $$s build/icon.svg -o $(ICONS)/$${s}x$${s}/apps/choopa-chat.png; \
	  elif [ $$s = 512 ]; then cp src/icon.png $(ICONS)/512x512/apps/choopa-chat.png; fi; \
	done
	@if [ -f $(DATA)/applications/choopa-chat.desktop ]; then \
	  echo "Kept the existing menu entry ($(DATA)/applications/choopa-chat.desktop)."; \
	else \
	  printf '%s\n' '[Desktop Entry]' 'Name=Choopa Chat' 'Comment=Calls, messages and screen sharing' \
	    'Exec=$(strip $(LAUNCHER) $(PREFIX)/$(APP).AppImage) --no-sandbox %U' 'Icon=choopa-chat' 'StartupWMClass=choopa-chat' \
	    'Type=Application' 'Categories=Network;' 'Keywords=call;voice;screenshare;chat;' \
	    > $(DATA)/applications/choopa-chat.desktop; \
	fi
	-gtk-update-icon-cache --force --ignore-theme-index $(ICONS) >/dev/null 2>&1
	-update-desktop-database $(DATA)/applications >/dev/null 2>&1
	-kbuildsycoca6 >/dev/null 2>&1
	@echo "Installed $(PREFIX)/$(APP).AppImage; Choopa Chat is in the app menu."

uninstall:
	rm -f $(PREFIX)/$(APP).AppImage $(DATA)/applications/choopa-chat.desktop
	rm -f $(ICONS)/*/apps/choopa-chat.png $(ICONS)/scalable/apps/choopa-chat.svg
	-gtk-update-icon-cache --force --ignore-theme-index $(ICONS) >/dev/null 2>&1
	-kbuildsycoca6 >/dev/null 2>&1

# Refresh the noise-suppression worklets from the npm package
vendor: node_modules
	npm run vendor

clean:
	rm -rf dist
