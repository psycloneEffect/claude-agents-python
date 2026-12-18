---
name: tooling-survey-2026-10
description: 2026-10-07 survey of pytest-cov, pre-commit, mypy, pydantic-settings for meet-scripter-alpha; versions, typing status of 3rd-party libs, settings design
metadata:
  type: project
---

Surveyed 2026-10-07 (PyPI JSON / official docs). Versions go stale.

- pytest-cov 7.1.0 (2026-03-21, MIT): requires pytest>=7, coverage[toml]>=7.10.6 (no upper bound on pytest; explicit 9.1 testing unverified).
- pre-commit 4.6.2 (py>=3.10). astral-sh/ruff-pre-commit latest tag v0.16.10 (= .venv ruff). Hook ids: ruff-check, ruff-format (lint before format).
- mypy 2.4.0 (2026-10-01, py>=3.10, classifiers 3.13/3.14). New dep: ast-serialize.
- Typing: anthropic, flet, pydantic ship py.typed (seen in .venv). faster_whisper, ctranslate2, PyAudioWPatch: no py.typed / stubs in upstream repo listing -> ignore_missing_imports override.
- pydantic-settings 2.15.0 (2026-08-07, MIT): pydantic>=2.7, python-dotenv, typing-inspection. Docs moved to https://pydantic.dev/docs/validation/latest/concepts/pydantic_settings/
- Settings design: keep Settings as frozen model; private BaseSettings subclass with settings_customise_sources returning EnvSettingsSource(env_vars=mapping) so injected env is the only source; ValidationError -> ConfigurationError (message must contain env var name; existing tests use match=key).
- Pitfall: .env does not populate os.environ, so ANTHROPIC_API_KEY in .env is not seen by the SDK.
