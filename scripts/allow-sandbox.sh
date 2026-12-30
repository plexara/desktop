#!/bin/sh
# Lets the app that is built in this folder start Chromium's sandbox on Ubuntu 23.10 and later, where
# AppArmor keeps user namespaces from programs it does not know. Run it once, with sudo. It names two
# programs in this folder and changes nothing for others.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
profile=/etc/apparmor.d/plexara-desktop-development
cat >"$profile" <<PROFILE
abi <abi/4.0>,
include <tunables/global>

profile plexara-desktop-development "$root/{node_modules/electron/dist/electron,release/linux*-unpacked/plexara-desktop}" flags=(unconfined) {
  userns,
}
PROFILE
apparmor_parser --replace "$profile"
