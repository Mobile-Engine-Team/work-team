#!/bin/bash

# FPM invokes post-remove for both removal and upgrade. Debian passes a named
# action; rpm passes the number of remaining installed versions. Never remove
# a new installation's alternatives entry while the old version is upgraded.
case "$1" in
    remove|purge|0) ;;
    *) exit 0 ;;
esac

executable_path='${installDir}/${executable}'
executable_link='/usr/bin/${commandName}'
if command -v update-alternatives >/dev/null 2>&1; then
    update-alternatives --remove '${executable}' "$executable_path" || echo '[MobileWork] Could not remove the package alternatives target.' >&2
fi

# Only exact direct links belonging to this package may be removed. Package
# payload and old installation directories remain the package manager's job.
if [[ -L "$executable_link" ]]; then
    link_target=$(readlink "$executable_link")
    if [[ "$link_target" == "$executable_path" ]]; then
        rm -f -- "$executable_link" || echo '[MobileWork] Could not remove the package command link.' >&2
    fi
fi
if hash update-mime-database 2>/dev/null; then
    update-mime-database /usr/share/mime || true
fi
if hash update-desktop-database 2>/dev/null; then
    update-desktop-database /usr/share/applications || true
fi
