---
name: api-doc
description: Extracts endpoints from route definitions and generates a draft OpenAPI spec. Use for "write the API spec", "generate OpenAPI" or "/api-doc".
metadata:
  version: "1.0.0"
---

# api-doc

## Overview
Extracts methods, paths and path parameters from FastAPI / Flask / Express route definitions and generates a draft OpenAPI 3.1 spec (JSON). Claude reads the handlers and fills in request / response schemas, descriptions and error responses.

## When to use
- Documenting an existing service that has no API spec, agreeing on the interface with the frontend
- `/api-doc [path] [--title "Service API"]`

## Steps
1. If the framework can generate OpenAPI itself (such as FastAPI's `/openapi.json`), prefer that and use this skill to fill the gaps.
2. Run the script below as `scripts/api_doc.py` to get a draft.
3. For each operation, Claude reads the handler and fills in the following.
   - `requestBody` / `responses` schemas (from Pydantic, Zod or type definitions)
   - Whether authentication is required (`security`), and error responses (400/401/403/404/422/500)
4. Save the result as `openapi.json` (or convert it to YAML) and report a list of open items.

## Design (OOP)
```mermaid
classDiagram
    class Endpoint {+method +path +handler +source +line}
    class RouteExtractor {<<abstract>> +extract(path, text) list~Endpoint~ #normalize(path) str}
    RouteExtractor <|-- FastApiExtractor
    RouteExtractor <|-- FlaskExtractor
    RouteExtractor <|-- ExpressExtractor
    OpenApiBuilder --> Endpoint
    ApiDocGenerator o-- RouteExtractor
    ApiDocGenerator --> OpenApiBuilder
```
- Each extractor normalizes its framework's path notation (`{id}` / `<int:id>` / `:id`) to OpenAPI notation (**Template Method**: `normalize`).
- `OpenApiBuilder` assembles the spec step by step with the **Builder pattern**.

## Implementation (helper script: scripts/api_doc.py)
```python
#!/usr/bin/env python3
"""api-doc helper script: generates an OpenAPI 3.1 draft from route definitions."""

from __future__ import annotations

import argparse
import json
import re
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass
from pathlib import Path
from typing import Any

__version__ = "1.0.0"


@dataclass(frozen=True)
class Endpoint:
    method: str
    path: str
    handler: str
    source: str
    line: int

    @property
    def path_params(self) -> list[str]:
        return re.findall(r"\{(\w+)\}", self.path)


class RouteExtractor(ABC):
    suffixes: tuple[str, ...]

    @abstractmethod
    def extract(self, source: Path, text: str) -> list[Endpoint]: ...

    def normalize(self, path: str) -> str:
        return path

    @staticmethod
    def _next_handler(lines: list[str], start: int) -> str:
        for line in lines[start : start + 5]:
            m = re.search(r"(?:def|function)\s+(\w+)", line)
            if m:
                return m.group(1)
        return "anonymous"


class FastApiExtractor(RouteExtractor):
    suffixes = (".py",)
    _RE = re.compile(r"@\w+\.(get|post|put|patch|delete)\(\s*[\"']([^\"']+)")

    def extract(self, source: Path, text: str) -> list[Endpoint]:
        lines, out = text.splitlines(), []
        for i, line in enumerate(lines):
            m = self._RE.search(line)
            if m:
                out.append(
                    Endpoint(
                        m[1].upper(),
                        self.normalize(m[2]),
                        self._next_handler(lines, i + 1),
                        str(source),
                        i + 1,
                    )
                )
        return out


class FlaskExtractor(RouteExtractor):
    suffixes = (".py",)
    _RE = re.compile(r"@\w+\.route\(\s*[\"']([^\"']+)[\"'](?:.*methods\s*=\s*\[([^\]]+)\])?")

    def extract(self, source: Path, text: str) -> list[Endpoint]:
        lines, out = text.splitlines(), []
        for i, line in enumerate(lines):
            m = self._RE.search(line)
            if not m:
                continue
            methods = re.findall(r"[A-Za-z]+", m[2]) if m[2] else ["GET"]
            for method in methods:
                out.append(
                    Endpoint(
                        method.upper(),
                        self.normalize(m[1]),
                        self._next_handler(lines, i + 1),
                        str(source),
                        i + 1,
                    )
                )
        return out

    def normalize(self, path: str) -> str:
        return re.sub(r"<(?:\w+:)?(\w+)>", r"{\1}", path)


class ExpressExtractor(RouteExtractor):
    suffixes = (".js", ".ts", ".mjs", ".cjs")
    _RE = re.compile(r"\b(?:app|router)\.(get|post|put|patch|delete)\(\s*[\"'`]([^\"'`]+)")

    def extract(self, source: Path, text: str) -> list[Endpoint]:
        out = []
        for i, line in enumerate(text.splitlines()):
            for m in self._RE.finditer(line):
                handler = re.search(r",\s*(\w+)\s*\)", line)
                out.append(
                    Endpoint(
                        m[1].upper(),
                        self.normalize(m[2]),
                        handler.group(1) if handler else "inline",
                        str(source),
                        i + 1,
                    )
                )
        return out

    def normalize(self, path: str) -> str:
        return re.sub(r":(\w+)", r"{\1}", path)


class OpenApiBuilder:
    def __init__(self, title: str, version: str) -> None:
        self._spec: dict[str, Any] = {
            "openapi": "3.1.0",
            "info": {"title": title, "version": version},
            "paths": {},
        }

    def add(self, ep: Endpoint) -> OpenApiBuilder:
        op = {
            "operationId": ep.handler,
            "summary": "TODO",
            "description": f"Source: {ep.source}:{ep.line}",
            "parameters": [
                {"name": p, "in": "path", "required": True, "schema": {"type": "string"}}
                for p in ep.path_params
            ],
            "responses": {"200": {"description": "TODO"}},
        }
        if ep.method in {"POST", "PUT", "PATCH"}:
            op["requestBody"] = {
                "required": True,
                "content": {"application/json": {"schema": {"type": "object"}}},
            }
        self._spec["paths"].setdefault(ep.path, {})[ep.method.lower()] = op
        return self

    def build(self) -> dict[str, Any]:
        self._spec["paths"] = dict(sorted(self._spec["paths"].items()))
        return self._spec


class ApiDocGenerator:
    def __init__(self, extractors: list[RouteExtractor]) -> None:
        self.extractors = extractors

    def collect(self, root: Path) -> list[Endpoint]:
        files = (
            [root]
            if root.is_file()
            else [
                p
                for p in root.rglob("*")
                if p.is_file() and not {"node_modules", ".venv", ".git", "dist"} & set(p.parts)
            ]
        )
        found: dict[tuple[str, str], Endpoint] = {}
        for path in sorted(files):
            matching = [e for e in self.extractors if path.suffix in e.suffixes]
            if not matching:
                continue
            try:
                text = path.read_text(encoding="utf-8")
            except UnicodeDecodeError:
                continue
            for ex in matching:
                for ep in ex.extract(path, text):
                    found.setdefault((ep.method, ep.path), ep)
        return list(found.values())


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path, nargs="?", default=Path("."))
    parser.add_argument("--title", default="API")
    parser.add_argument("--api-version", default="0.1.0")
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    endpoints = ApiDocGenerator([FastApiExtractor(), FlaskExtractor(), ExpressExtractor()]).collect(
        args.target
    )
    builder = OpenApiBuilder(args.title, args.api_version)
    for ep in endpoints:
        builder.add(ep)
    print(json.dumps(builder.build(), ensure_ascii=False, indent=2))
    print(f"Endpoints found: {len(endpoints)}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

## Output format
- `openapi.json` (OpenAPI 3.1.0)
- In Markdown: "Endpoints", "Items with unsettled schemas" and "Items where authentication requirements are unclear"

## Constraints and notes
- v1.0.0 doesn't resolve router prefixes (`APIRouter(prefix=...)`, `app.use('/api', router)`). Claude adds them by hand.
- Dynamically registered routes can't be detected.
- Path parameters are always typed as `string`. Claude corrects them to match the implementation.

## Versioning (SemVer)
- MAJOR: changing the OpenAPI version produced; incompatible CLI changes
- MINOR: support for more frameworks, new features such as prefix resolution
- PATCH: extraction fixes

| Version | Date | Changes |
|---|---|---|
| 1.0.0 | 2026-10-13 | Initial release (implemented by inference from the summary of an article) |
