# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

"Not Al" is a minimal, Obsidian-style note app for Linux. It is built with Tauri 2: a Rust backend and a vanilla-JS frontend running in WebKitGTK. It opens and edits Markdown and TXT. It can also read PDF, DOCX, XLSX/XLS/ODS, CSV, HTML, images and videos. The UI is light-theme only, and the UI text is in Turkish.

## Commands

Rust lives in `~/.cargo`, so run `source ~/.cargo/env` before cargo or tauri commands.

- **Rebuild the CodeMirror bundle:** `npm run editor`
  - Do this after any change to `editor/main.js`.
  - It runs esbuild and writes `ui/vendor/editor.js`, which is committed and loaded directly; there is no frontend build step.
- **Build the .deb:** `npx tauri build --bundles deb`
  - Do not `pkill -x not-al`: the user's installed `/usr/bin/not-al` has the same name and is usually open. Stop only processes you started, by PID.
  - Output goes to `src-tauri/target/release/bundle/deb/Not Al_<ver>_amd64.deb`.
  - The user installs it with `sudo apt install "./src-tauri/target/release/bundle/deb/Not Al_<ver>_amd64.deb"`.
- **Development:** `npm run dev` runs `tauri dev`.
- **Syntax checks:**
  - JS: `node --check ui/app.js`
  - Rust: `cd src-tauri && cargo check`
- **Tests:** `npm test` runs both suites below. There is no linter.
  - `npm run test:js`: `node --test` over `tests/*.test.js`, which test the pure helpers in `ui/lib.js`.
  - `npm run test:rust`: `cargo test` over `src-tauri/src/tests.rs`. Each test works in its own temp folder.
  - `npm run test:ui`: smoke test of the real app on a hidden Xvfb display (see Testing).

## Testing

Test the cheapest way first; touch the GUI last.

**After every change to the code, run `npm test` before you say the work is done, and report the result.** If a test fails, fix the code (or the test, if the behavior change was intended) and run it again. When the change is visible in the UI, also check it with `tests/ui/run.sh` and look at a screenshot.

1. **Logic goes in testable places.**
   - Pure JS (no DOM, no Tauri) belongs in `ui/lib.js`, with a test in `tests/lib.test.js`.
   - Backend logic gets a `#[test]` in `src-tauri/src/tests.rs`. Async commands are called with `tauri::async_runtime::block_on`.
   - Add a test for every bug you fix there.
2. **The GUI is tested only on a hidden Xvfb display, never on the user's screen.**
   - The user works on their real desktop (`DISPLAY=:0`/`:1`). Never launch the app there, never send `xdotool` input to it, and never screenshot it.
   - Never test in Chrome or a headless browser. There is no `window.__TAURI__` there, and WebKitGTK renders differently.
   - Use `tests/ui/run.sh`:
     - `start` builds the debug binary and starts Xvfb on a free display (`:99` and up). It launches the app with an isolated profile (fresh localStorage) and a throwaway vault (`NOT_AL_VAULT`, seeded with sample md/txt/csv), so it never touches `~/Notlar`.
     - `x <xdotool args>` sends input to that display, e.g. `x key ctrl+e` or `x mousemove 100 170 click 1`. There is no window manager: the window is at 0,0 and 1100×720.
     - `shot [file]` takes a screenshot. Open the PNG with the Read tool to see it. This is how to check visual work: rendering, layout, zoom, PDF, video.
     - `stop` kills only the processes the script started.
     - `smoke` runs start, checks that something was drawn, then stops.
   - To test a release build, set `NOT_AL_BIN=src-tauri/target/release/not-al`.
   - Put extra test files in the throwaway vault (`$NOT_AL_UI_DIR/kasa`, printed by `start`), not in `~/Notlar`.

**Bump the version on every build the user receives.** Change it in both `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`.

`kur.sh` is a one-shot installer for a fresh machine. It installs apt dependencies, Rust, runs the build and installs the deb.

## Architecture

### Backend: `src-tauri/src/main.rs`

All backend code is in this single file except the calendar reminders (`src-tauri/src/takvim.rs`), and every command is async. File-system commands work on absolute paths inside a "vault" folder (default `~/Notlar`).

- **Format conversion** happens in Rust and is returned to the frontend:
  - `read_docx` is a hand-written zip + quick-xml state machine (`Dx`). It produces HTML and inlines images as data URIs.
  - `read_sheet` uses calamine and is capped at 5000 rows.
  - `render_md` uses pulldown-cmark and is used only for preview mode.
- **`read_bytes`** returns a raw `ipc::Response`; it is used for PDFs.
- **Videos** (MP4, WebM, MKV, MOV…) play in a custom player (`videoPlayer` in `app.js`: seek bar, volume, speed, loop, fullscreen, keyboard shortcuts). GStreamer cannot open `asset://` URLs, so `media_base` returns the address of a small HTTP server on 127.0.0.1 (random port + token, Range support, video extensions only) that streams the file.
- **`trash`** moves items into `<vault>/.cop`. `list_tree` skips dotfiles, errors if the root is missing, and follows symlinked folders (the user's vault has some) but enters each real folder only once; a link to a folder that is itself in the vault is shown empty. `NOT_AL_VAULT` overrides the default vault (used by tests).
- **`read_text` / `write_text`** keep a path → format registry: non-UTF-8 files are read as Windows-1254 and written back in it, CRLF files get CRLF back. Writes are atomic (temp file + rename). rename/move/trash/restore move registry entries.
- **`save_attachment` / `import_file`** write into an `ekler/` folder next to the note.
- **New commands** must be added to the `invoke_handler` list.
- **Window and plugin permissions** go in `src-tauri/capabilities/default.json`.
  - Example: `core:window:allow-destroy` is required for the JS `onCloseRequested` handler. Without it the window cannot close.

### Frontend: `ui/`

- **`ui/lib.js`** holds the pure helpers (`KIND`, path helpers, `low`/`slug`, `wikify`, CSV `csvDoc`/`csvText`, `parseQuery`, `headingsOf`). It has no DOM or Tauri access, so node can test it.
- **`ui/app.js`** is one ES module.
  - It uses `window.__TAURI__` (`withGlobalTauri`) and has no framework.
  - It imports the vendored pdf.js and `ui/vendor/editor.js`.
  - It loads `index.html` directly, so nothing is bundled except the editor.
- **Rendering** is dispatched through a `RENDER[kind]` table. Supported kinds are md, txt, html, img, video, docx, csv, sheet and pdf.
  - `showFile(tab)` tears down the previous view: it queues pending saves and disposes of PDF rendering and the editor view. Open text tabs keep their CodeMirror state (cursor, undo history) until closed; it is reused only while the file's text is unchanged.
  - csv and sheet share `showSheets`, which renders a `table.grid`. `enableColumnResize` adds a drag grip to the first row: the first drag freezes measured widths into a `<colgroup>` with `table-layout: fixed`, double-click returns to auto layout.
  - CSV is parsed into a `csvDoc` (separator, EOL, BOM, trailing newline); untouched rows are written back verbatim and a no-op edit does not save. Both panes share one `csvDoc` when the same CSV is open twice.
  - CSV cells behave like a spreadsheet: click selects, double-click/F2/typing edits, Delete clears the selected range, arrows/Enter/Tab move, Shift extends. Row/column insert-delete lives in the right-click menu (`#sheetmenu`), not in a toolbar, and copy/cut/paste use TSV.
- **Panes:** four `.work-pane` elements (0 = primary). `#workspace[data-layout]` is `single | side | stack | quad`; the splitter ratios live in localStorage (`splitSide`, `splitStack`, `quadX`, `quadY`). Each pane has its own `tabs`/`active` and they are persisted together as `paneTabs`; `showPaneTab(pane, tab)` opens any file kind in any pane. The layout menu is the Düzen section of the `#fmt` popup (right-click a tab bar).
- **Tabs** (`paneTabs`) are persisted in localStorage and restored on startup (old `tabs` key is migrated). Renaming or trashing a file in the tree must update or close the matching tabs in every pane.
- **Editing:**
  - md and txt files always open straight into the CodeMirror editor, and saves happen automatically.
  - Ctrl+E toggles a read-only rendered preview, which uses `render_md`. Its HTML goes through `safeHtml` (tag/attribute allowlist, ids prefixed `u-`): raw HTML in a note must never run in the app page, which has the Tauri API.
  - A tab does not cache its text: switching back re-reads the file (or the pending/failed save), and window focus reloads open md/txt/csv that changed on disk. Failed saves stay in `failedSaves` and closing the window asks before discarding them.
  - The formatting actions in the `FMT` object open from the right-click `#fmt` popup, not a toolbar. They operate through a textarea-like adapter API.
- **Ctrl+H replace** works only in the md/txt editor (md preview switches to the editor). Replace-all is one CodeMirror transaction, so a single Ctrl+Z undoes it. `Ctrl+Shift+B` is the heading shortcut (Ctrl+H used to be).
- **Global search (Ctrl+Shift+F)**: `parseQuery` splits the query into terms (AND per file), `"phrases"`, `-exclude`, `yol:`/`-yol:` path filters (applied in JS) and one `/regex/`. `search_all` caches decoded + case-folded file text by mtime/size and returns snippet marks as UTF-16 offsets. Replace-in-files (⇄) needs one term or a regex, touches only md/txt, and edits notes that are open through their editor (undoable) and other files with `write_text`.
- **Outline (Ctrl+Shift+O)** replaces the tree in the sidebar like global search does (`body.outline`); `headingsOf` skips fenced code. Its button (`.ol-btn`) sits next to Önizle in each pane bar, only for md. **Heading folding** uses lang-markdown's fold service with `codeFolding()` and a ▾/▸ widget (`headingFold` in `editor/main.js`); `setHits` unfolds a fold that hides the current hit.
- **Calendar (Ctrl+Shift+T)** replaces the tree in the sidebar (`body.calendar`). Plans are lines in `<vault>/Takvim.md` (`- 2026-12-17 14:30 Metin`, no time = all day); `parsePlans` in `ui/lib.js` and `parse_line` in `takvim.rs` must accept the same lines.
  - Reminders: `calendar_setup` installs the `not-al-hatirlat` systemd user timer (every 5 min), which runs `not-al --hatirlat <data dir>`: one check, at most one `notify-send`, exit. No loops or retries in the process; sent alerts are saved to `takvim-durum.json` *before* notifying so they cannot repeat.
  - Debug builds and runs with `NOT_AL_VAULT` never touch the user's systemd.
- **Command palette (Ctrl+Shift+P)**: the `COMMANDS` table in `app.js`; recently used commands are kept in localStorage `recentCmds`.
- **Ctrl+F search** works differently per view:
  - editor: `setHits` decorations
  - DOM views: `<mark>` wrapping
  - PDF: highlight boxes from text content
- **Zoom (Ctrl+wheel):**
  - md, txt and pdf: the `--z` CSS variable scales font size or page layout. `--z` is snapped so that `16 * --z` is a whole pixel; fractional font sizes look blurry in WebKitGTK.
  - Other views: CSS `zoom`.
- **HTML files** are shown in a sandboxed iframe.
  - Scriptless HTML gets `allow-same-origin`, so Ctrl+F can search it.
  - HTML with `<script>` (slide decks) gets `allow-scripts` only. The iframe stays in an opaque origin, so it cannot reach the app DOM or the Tauri API, but Ctrl+F cannot read into it and relative subresources do not load.
- **Images** come from the asset protocol via `convertFileSrc`, with scope `**`.
- **The sidebar** is resizable: `#grip` drags its width, which is persisted in localStorage as `sidew`. Double-click resets it to 240px.

### Editor: `editor/main.js`

This is the CodeMirror 6 source, bundled to `ui/vendor/editor.js`.

- **Live preview:** `livePreview` is a ViewPlugin that walks the Lezer markdown tree.
  - It hides syntax marks (headers, emphasis, code, quote and link markers) on every line except the cursor's line.
  - It replaces syntax with widgets: images, task checkboxes, bullets and horizontal rules.
  - It handles `[[wiki]]` links with a regex.
  - Fenced code blocks use `codeLanguages` (bash, python, java, js/ts, json, html/css, sql, c/cpp, rust, yaml). When the cursor is outside a closed block, the ``` fences are hidden and the language name is shown as a small label.
- **`createEditor()`** returns a textarea-like adapter. Its API is `value`, `selectionStart/End`, `setSelectionRange`, `replaceRange`, `setHits`, `destroy`, and so on, and `app.js` is written against that API.
