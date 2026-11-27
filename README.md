# Pixel Pocket

A pixel art studio made for phones. It runs in the browser and is hosted free on GitHub Pages.
Art saves by itself. When the shared gallery is set up, anything drawn on one device shows up on
every other device that opens the site.

## What it can do

- **Drawing:** pencil (with "Clean" lines), eraser, fill (or replace a colour everywhere), colour picker, line, rectangle, circle, dither brush, select/move/copy/paste, move layer, brush sizes 1–4, mirror drawing on X and Y.
- **Phone gestures:** pinch to zoom, drag with two fingers to move around, tap with two fingers to undo and three fingers to redo, hold still to pick a colour. There is also an option to draw just above your finger.
- **Layers:** add, duplicate, hide, opacity, reorder, merge, rename.
- **Animation:** frames, onion skin, playback speed, live mini preview.
- **Colours:** ready-made palettes (Sweetie 16, PICO-8, Endesga 32, Game Boy and more), add your own, recent colours, grab colours from the art.
- **Templates:** save any art as a template. Includes the 31 sprites from the artist's sheet (plus 11 animations built from them) and a few starters.
- **Import:** turn a photo into pixel art, or add a picture as a layer.
- **Export:** PNG at any scale, animated GIF, sprite sheet, project file. On phones it opens the share menu.
- **Shared gallery:** saves to the site's own GitHub repo, so everyone opening the site sees the art.
- **Other:** works offline, can be installed to the home screen, Trash with undo, backup and restore, resize/flip/rotate, tile preview for patterns, keyboard shortcuts on a computer.

## Setup (one time)

1. Push this folder to a GitHub repo, for example `pixel-pocket`, and turn on **Settings → Pages → Deploy from branch → main / (root)**.
2. Open `https://<your-username>.github.io/pixel-pocket/`. The site works out the repo from its own address, so anyone who opens it can already **see** the gallery.
3. To **save** from a device, make a token: on GitHub open **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**. Give it access to **only this repo**, with **Contents: Read and write**.
4. In the app, open **Settings** (the gear), paste the token and press **Save & test**.
5. Press **Copy setup link** and send it to the artist. Opening that link on their phone connects it in one tap. Keep the link private, because anyone who has it can edit the gallery.

The art is stored on a separate `gallery` branch (`art/<id>.json` plus a PNG preview, and `templates/…`), so saving art never rebuilds the website.

## Run it locally

```powershell
python -m http.server 8790 --directory D:\PixelPocket
```

Then open http://localhost:8790. Everything except the shared gallery works locally; for that,
type the owner and repo into Settings.

## Re-making the sprite sheet templates

```powershell
python tools\sheet_to_templates.py tools\source\sprite-sheet.webp 353 177 44 8 4
```

The arguments are the sheet's real size in pixels (353×177), the cell spacing (44), columns and rows.
The script prints a self-check. It rewrites `js/sheet-templates.js`; names are set in the script.

## Files

- `index.html`, `css/style.css`: the page.
- `js/app.js`: gallery, templates, settings, start-up.
- `js/editor.js`: drawing editor (tools, gestures, layers, frames, palette).
- `js/model.js`: art data format, compositing. `js/gif.js`: GIF encoder. `js/export.js`: exports.
- `js/store.js`: on-device storage. `js/cloud.js`: GitHub API. `js/sync.js`: keeps device and GitHub in step.
- `sw.js`, `manifest.webmanifest`, `icons/`: offline and home-screen app support.
