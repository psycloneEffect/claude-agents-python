---
name: api-doc
description: ルーティング定義からエンドポイントを抽出し OpenAPI 仕様書のドラフトを生成する。「API 仕様書を作って」「OpenAPI 生成」「/api-doc」で使用。
metadata:
  version: "1.0.0"
---

# api-doc

## 概要
FastAPI / Flask / Express のルーティング定義からメソッド・パス・パスパラメータを抽出し、OpenAPI 3.1 のドラフト（JSON）を生成する。リクエスト/レスポンススキーマ、説明文、エラーレスポンスは Claude がハンドラ実装を読んで補完する。

## 使うタイミング
- API 仕様書がない既存サービスの文書化、フロントエンドとの I/F 合意
- `/api-doc [パス] [--title "Service API"]`

## 手順
1. フレームワークが OpenAPI を自動生成できる場合（FastAPI の `/openapi.json` 等）はそれを優先し、本スキルは補完に使う。
2. 下記スクリプトを `scripts/api_doc.py` として実行し、ドラフトを得る。
3. Claude が各オペレーションについてハンドラを読み、以下を補完する。
   - `requestBody` / `responses` のスキーマ（Pydantic・Zod・型定義から）
   - 認証要否（`security`）、エラーレスポンス（400/401/403/404/422/500）
4. 生成物を `openapi.json`（または YAML 変換）として保存し、未確定項目を一覧で報告する。

## 設計（OOP）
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
- 各 Extractor が自フレームワークのパス表記（`{id}` / `<int:id>` / `:id`）を OpenAPI 表記へ正規化する（**Template Method**: `normalize`）。
- `OpenApiBuilder` は**Builder パターン**で段階的に仕様書を組み立てる。

## 実装（補助スクリプト: scripts/api_doc.py）
```python
#!/usr/bin/env python3
"""api-doc 補助スクリプト: ルーティング定義から OpenAPI 3.1 ドラフトを生成する。"""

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
    print(f"抽出エンドポイント数: {len(endpoints)}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

## 出力フォーマット
- `openapi.json`（OpenAPI 3.1.0）
- Markdown で「エンドポイント一覧」「スキーマ未確定の項目」「認証要否が不明な項目」

## 制約・注意
- ルーター接頭辞（`APIRouter(prefix=...)`、`app.use('/api', router)`）は v1.0.0 では解決しない。Claude が手動で付与する。
- 動的に登録されるルートは検出不可。
- パスパラメータの型は一律 `string`。実装に合わせて Claude が修正する。

## バージョン管理（SemVer）
- MAJOR: 出力する OpenAPI バージョンの変更、CLI の非互換変更
- MINOR: フレームワーク対応の追加、prefix 解決などの機能追加
- PATCH: 抽出の不具合修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-10-13 | 初版（記事の概要から推測して実装） |
