---
name: exe-build-flet-pyinstaller
description: Options required for the exe build (PyInstaller + flet), and pitfalls when reviewing CI/release settings
metadata:
  type: project
---

The flet-desktop 1.0.4 wheel doesn't bundle the Flutter client (`flet_desktop/app/` is empty).
At run time it downloads `flet-windows.zip` from GitHub Releases into `~/.flet/client/`.
A plain `pyinstaller --windowed packaging/run_gui.py` doesn't work.

**Why:** The prototype build that worked locally (`build/pyinstaller/meet-scripter-gui.spec`, untracked) used
`collect_submodules('src')` and `collect_all` (ctranslate2, faster_whisper, flet, flet_desktop,
anthropic, pyaudiowpatch, onnxruntime), `datas=[flet-windows.zip -> flet_desktop/app]`,
`pathex=['.']` and `console=True`. The smoke test passed because `~/.flet/client` was cached.
When release.yml was first written, none of this was reflected in it (raised in the review on 2026-10-13).

**How to apply:** For changes to release.yml / packaging/, check that the options above are in the .spec or on the command line,
that CI fetches and bundles flet-windows.zip, and that the exe gets a smoke-test launch.

Related: editable installs use the setuptools finder (MAPPING in `__editable___*_finder.py` maps `src` per directory).
The Dockerfile's "create an empty src/__init__.py and overwrite it later with COPY" is fine with this approach.
