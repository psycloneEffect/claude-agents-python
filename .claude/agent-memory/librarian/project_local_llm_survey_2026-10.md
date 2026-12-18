---
name: local-llm-survey-2026-10
description: 2026-10-07 survey of Japanese-capable local LLMs for Ollama minutes generation; landscape moved past Gemma3/Qwen3/Llama-Swallow
metadata:
  type: project
---

Surveyed 2026-10-07 (mostly secondary sources; Nejumi board itself not fetched).

- Landscape: Gemma 4 (2026-04-02, Apache 2.0, e2b/e4b/12b/26b MoE/31b; Ollama `gemma4:*`, 128K-256K ctx, thinking supported). Qwen3.5 (0.8b-122b, 256K, Ollama `qwen3.5:*`), Qwen3.6 27B / 35B-A3B exist. Nemotron Nano 9B v2 Japanese (NVIDIA, 128K, not in Ollama library as far as seen; GGUF via HF, Mamba hybrid, Ollama/vLLM accuracy gap 91.2 vs 83.5 JCommonsenseQA).
- Swallow: latest are Qwen3-Swallow (8B/30B-A3B/32B), GPT-OSS Swallow (20B/120B); Llama-3.x-Swallow is old (70B 3.3, Mar 2025). ELYZA latest open = Llama-3.1-ELYZA-JP-70B (2024), stale.
- Nejumi 4 (Jul 2026, via classmethod): Gemma 4 31B 0.8077 (3rd among open), Qwen3.6/3.5 27B class >0.80, Qwen3.5 <=10B top 0.711.
- Pitfall: Ollama structured output + thinking models had invalid JSON issues; Ollama 0.34.4 reportedly fixed single-pass (unverified primary). Gemma 4 recommended sampling temp=1.0 (project uses temp 0).
