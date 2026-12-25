---
name: docker-ci-conventions
description: Design policy for Docker Engine based CI (Dockerfile/compose/workflows), and review findings that tend to recur
metadata:
  type: project
---

Policy: don't use Docker Desktop, because it is paid. Use the Docker Engine that comes with GitHub-hosted runners, and Docker Engine on WSL2 locally.
Linux containers run only lint/mypy/pytest. The app depends on WASAPI and is Windows-only; the exe is built on a Windows runner and attached to a Release on v* tags.

Findings that tend to recur (review on 2026-10-13):
- `docker compose run` doesn't rebuild if the image already exists. After source changes, `--build` is needed (otherwise tests pass against the old image).
- Don't embed GitHub expressions such as `${{ github.ref_name }}` directly in shell code (pass them through env).
- After actions/cache restores a bind mount, it is owned by the runner's uid. If the container's uid differs, `chmod -R a+rwX` is needed (a non-recursive chmod isn't enough).
- `*.py[cod]` / `*.egg-info/` in `.dockerignore` only apply at the root (subdirectories need `**/`). Little practical harm.
- constraints.txt comes from pip freeze on Windows. Linux-only transitive dependencies aren't pinned. Windows-only packages in it are no problem, since pip ignores them.

**How to apply:** For CI/Docker diffs, check against the list above first.
