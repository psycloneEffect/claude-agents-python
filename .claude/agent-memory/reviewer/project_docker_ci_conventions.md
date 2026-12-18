---
name: docker-ci-conventions
description: Docker Engine ベース CI (Dockerfile/compose/workflows) の設計方針と、レビューで指摘した再発しやすい点
metadata:
  type: project
---

方針: Docker Desktop は有償なので使わない。GitHub ホストランナー標準の Docker Engine、ローカルは WSL2 の Docker Engine。
Linux コンテナは lint/mypy/pytest のみ。アプリは WASAPI 依存で Windows 専用、exe は Windows ランナーでビルドして v* タグで Release 添付。

再発しやすい点 (2026-10-13 レビュー):
- `docker compose run` はイメージが既にあると再ビルドしない。ソース変更後は `--build` が要る (古いイメージでテストが通る)。
- GitHub 式 `${{ github.ref_name }}` をシェル本文に直接埋め込まない (env 経由にする)。
- actions/cache 復元後の bind mount は所有者がランナー uid になる。コンテナ uid が異なるなら `chmod -R a+rwX` が必要 (非再帰の chmod は不足)。
- `.dockerignore` の `*.py[cod]` / `*.egg-info/` はルート直下にしか効かない (サブディレクトリは `**/` が要る)。実害は小さい。
- constraints.txt は Windows で pip freeze したもの。Linux 専用の推移依存は固定されない。Windows 専用パッケージが入っていても pip は無視するので問題なし。

**How to apply:** CI/Docker 関連の差分では上記を最初に照合する。
