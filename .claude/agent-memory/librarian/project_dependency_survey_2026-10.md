---
name: dependency-survey-2026-10
description: 2026-10-07 survey for meet-scripter-alpha deps (audio/STT/Claude/Ollama/dotenv/extras); versions and decisions
metadata:
  type: project
---

Surveyed 2026-10-07 (PyPI JSON / official docs). Versions will go stale; re-check before pinning.

- PyAudioWPatch 0.2.12.9 (2026-10-06): cp313 win_amd64 wheel exists. Apache-2.0. Import name `pyaudiowpatch`.
- faster-whisper 1.2.1 (2025-10-31, MIT): pure wheel; needs ctranslate2>=4,<5, onnxruntime, av, tokenizers, huggingface-hub.
- ctranslate2 4.8.2: cp313 win_amd64 wheel exists (19.2MB).
- anthropic 1.11.0, MIT, deps incl. httpx2 (odd name, as reported by PyPI JSON; unverified further), pydantic, anyio, jiter.
- Structured outputs: `output_config={"format": {"type":"json_schema","schema":...}}`, no beta header; strict tool use also OK. Docs say `output_format` param is deprecated; the same page shows `messages.parse(output_format=...)` (inconsistent, unverified).
- ollama 0.6.3 (2026-09-29, MIT): deps httpx, pydantic. `/api/chat` accepts JSON Schema in `format`.
- CI (.github/workflows/ci.yml) runs ubuntu-latest, `pip install -e ".[dev]"`, ruff check, pytest. So Windows-only audio deps must be optional (pyaudiowpatch has no Linux wheel).
- Decision: optional extras audio/stt/claude/ollama; dev only for CI.
