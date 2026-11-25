#!/bin/sh
# electron-builder strips any directory named node_modules from the package, including
# dist/assets/node_modules (icon/app fonts emitted by expo export). Re-embed them into app.asar.
set -e
RES="release/linux-unpacked/resources"
rm -rf /tmp/asar-embed && npx --yes @electron/asar extract "$RES/app.asar" /tmp/asar-embed
cp -r dist/assets/node_modules /tmp/asar-embed/dist/assets/
npx --yes @electron/asar pack /tmp/asar-embed "$RES/app.asar"
rm -rf /tmp/asar-embed
