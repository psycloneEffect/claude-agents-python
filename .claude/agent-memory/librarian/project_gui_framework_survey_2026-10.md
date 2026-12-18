---
name: gui-framework-survey-2026-10
description: 2026-10-07 Flet vs NiceGUI comparison for the desktop GUI; recommendation Flet 1.0.x, API names, pitfalls
metadata:
  type: project
---

Surveyed 2026-10-07. Recommendation: Flet (>=1.0.3). NiceGUI is the runner-up.

- flet 1.0.3 (Apache-2.0, py>=3.10). Deps: flet-cli, flet-web, flet-desktop (Flutter client, win wheel was ~40MB in 0.28.x; 1.0.3 size unverified), httpx, oauthlib, repath, msgpack.
- nicegui 3.17.1 (MIT, py>=3.10). Native needs the `native` extra (pywebview>=5.0.1,<7). Brings FastAPI/uvicorn/socketio.
- Flet 1.0 API: `ft.run(main)` (not ft.app), `ft.Button` (not ElevatedButton), `Colors.BLACK_12` style names, `FilePicker` added to `page.services`, `await picker.get_directory_path(dialog_title=..., initial_directory=...)` returns str|None.
- Flet 1.0 sync handlers run ON the event loop (not thread pool as in 0.28). Blocking work must go through `page.run_thread(fn)` (fire-and-forget) or `await asyncio.to_thread(fn)`. page.update is auto-called after handlers; thread-safety of update() from threads is not documented (unverified); official pattern is page.run_thread.
- NiceGUI: `ui.run(native=True, reload=False, window_size=...)`; `await run.io_bound(fn)`; folder dialog via `app.native.main_window.create_file_dialog(dialog_type=webview.FOLDER_DIALOG)` (pywebview API, from GitHub discussion #3100). Has pytest `User` fixture (nicegui.testing; not re-verified this session).
- Neither has a verified official pytest harness for Flet; keep UI logic in a presenter/view-model (application layer) and test that.
- Docs moved: docs.flet.dev -> flet.dev/docs/...
