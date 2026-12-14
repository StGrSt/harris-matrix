# Harris Matrix

Free, open-source software for archaeological stratigraphy. Record stratigraphic
units and their relations, have them checked for contradictions, and let the
program draw the Harris matrix for you.

It runs entirely on your own device: no account, no server, no subscription.

## What it does

**Record**

- Stratigraphic units and their relations (above / below)
- Units that are the same (same-as) or contemporary
- Periods, phases and sub-phases, with dating bounds for units that cannot be assigned exactly
- Groups of units, unit types with their own shapes and colours, custom attributes

**Check**

- Cycles, redundant relations and dating contradictions are reported while you work
- Imported data is validated before it enters your project, with suggestions for fixing what is wrong

**Draw**

- Automatic layout with orthogonal lines, period bands and group frames
- Works for large excavations: tested with matrices of several thousand units
- A built-in audit report checks the finished drawing against a fixed list of drawing rules

**Exchange**

- Import from CSV, JSON and XML exports of excavation databases, with an assistant for mapping your columns
- Export as SVG, PNG, CSV, GraphML, DOT, GeoPackage and as a self-contained HTML presentation
- Projects are plain files (`.hma.json`) that you can copy, back up and share

**More**

- Map view and 3D point-cloud viewer for spatial context
- Android app for recording on site; an exchange file moves projects between phone and computer
- German and English user interface

## Your data stays with you

Projects are stored in a working folder you choose on your own disk. There is
no server behind the application, so your project data is not uploaded anywhere.

One exception: voice input in the Android app uses the speech recognition
service of the device, on most phones the one from Google. That service may
process what you say on its own servers. It only runs while you have voice
input switched on; if you do not want that, do not use voice input.

## Getting started

You need [Node.js](https://nodejs.org) and Chrome or Edge. Firefox and Safari
cannot write to a folder on your disk, which the application requires.

```
cd web
npm install
npm run dev
```

Then open http://localhost:5173. On Windows, `start.bat` does the same in one step.

The Android app is built with Expo. It contains native modules, so it needs its
own build on a connected device (see `android/README.md`):

```
cd android
npm install
npx expo run:android
```

## How it is built

| Folder | Contents |
|---|---|
| `web/` | The application: React and TypeScript |
| `android/` | The Android app: Expo / React Native, sharing its state and rules with `web/` |
| `engine/` | Layout engine (`engine/layer-engine`) and drawing-rule checks: Rust, compiled to WebAssembly |
| `rules/` | Validation rules: a Rust library shared by the browser and the Android app |

The compiled modules are part of the repository. You only need
[Rust](https://rustup.rs) if you want to rebuild them: `engine/build.ps1` and
`rules/build.ps1` (PowerShell) build the modules and put them in place; the
required targets are listed at the top of each script.

## Feedback

Bug reports and suggestions from excavation practice are welcome: please open
an issue.

## About the name

The Harris matrix is a method devised by Edward C. Harris in 1973. This
project implements the method; it is not affiliated with or endorsed by him.

## License

Copyright (C) 2026 Stephan Gregor Stefan

This program is free software: you can redistribute it and/or modify it under
the terms of the GNU Affero General Public License, version 3, as published by
the Free Software Foundation. It is distributed in the hope that it will be
useful, but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See [`LICENSE`](LICENSE)
for the full text.

The compiled modules and the Android project template contain third-party
components under their own licenses: see
[`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md).
