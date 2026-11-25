# Coptic Khmi - Linux

Linux version of the Coptic dictionary mobile app (`coptic-dictionary-mobile`).
It runs the same React Native screens and data (dictionary, Bible, Learn Coptic, training, etc.) through
`react-native-web` inside an Electron window. The mobile repo is not modified; this is a separate copy.

## Run (development)

```
npm install --legacy-peer-deps
npm run build:web      # exports the app to dist/
npm start              # opens the Electron window
```

Needs Node 20+.

## Build a Linux app

```
npm run dist:linux     # AppImage + .deb in release/ (run on Linux)
```

Or unpackaged: `npx electron-builder --linux dir` after `npm run build:web`, then run
`release/linux-unpacked/coptic-dictionary-linux`.

## What differs from mobile

- The Bible JSON files are in `public/bible/` and load on demand (instead of being bundled in one script).
- The mobile-only "new version" popup and push-notification popup are turned off.
- Native-only features (push notifications, haptics, background fetch, media library) do nothing on desktop.
- Audio and Drive/GitHub links use the same URLs as the mobile app and need an internet connection.
- `app/` , `components/`, `hooks/` are copied from mobile and may drift. Re-copy files when the mobile app changes.

## Known differences / limits

- Learn Coptic lessons stream from Google Drive (via a local proxy built into the app). The mobile app's
  "download whole level for offline" is disabled in the web code path and not yet ported to desktop.
- Dictionary audio offline cache works through the browser cache (same as the mobile web path).

## Status

v1.0.1. Verified in Electron: dictionary search, Bible reader, Learn Coptic list and video playback, training menu,
name-in-Coptic, favorites, history, download/sync, about. RTL text direction matches an Arabic phone (Arabic right-aligned, English left-aligned). Exams, handwriting and share/export still being tested.
