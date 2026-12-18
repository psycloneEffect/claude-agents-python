---
name: exe-build-flet-pyinstaller
description: exe (PyInstaller + flet) ビルドで必須のオプションと、CI/リリース設定をレビューする際の落とし穴
metadata:
  type: project
---

flet-desktop 1.0.4 の wheel には Flutter クライアントが同梱されていない (`flet_desktop/app/` が空)。
実行時に GitHub Releases から `flet-windows.zip` を `~/.flet/client/` へ DL する。
素の `pyinstaller --windowed packaging/run_gui.py` では動かない。

**Why:** 手元で動いた試作ビルド (`build/pyinstaller/meet-scripter-gui.spec`, 未追跡) は
`collect_submodules('src')` と `collect_all` (ctranslate2, faster_whisper, flet, flet_desktop,
anthropic, pyaudiowpatch, onnxruntime)、`datas=[flet-windows.zip -> flet_desktop/app]`、
`pathex=['.']`、`console=True` を使っていた。スモークが通ったのは `~/.flet/client` のキャッシュがあったため。
release.yml を最初に書いた時点ではこれらが反映されていなかった (2026-10-13 レビューで指摘)。

**How to apply:** release.yml / packaging/ を触る変更では、上記のオプションが .spec か CLI に入っているか、
flet-windows.zip を CI で取得して同梱しているか、exe のスモーク起動があるかを確認する。

関連: editable install は setuptools の finder 方式 (`__editable___*_finder.py` の MAPPING で `src` をディレクトリ単位に対応付け)。
Dockerfile の「空 src/__init__.py を置いて後から COPY で上書き」は、この方式では問題ない。
