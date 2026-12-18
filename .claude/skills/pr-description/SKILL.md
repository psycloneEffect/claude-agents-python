---
name: pr-description
description: リポジトリの PR テンプレートに沿って、コミット履歴と変更ファイルから PR の説明文を作成する。「PR の説明書いて」「/pr-description」で使用。
metadata:
  version: "1.0.0"
---

# pr-description

## 概要
`.github/pull_request_template.md` などの PR テンプレートを読み込み、見出しごとに「概要」「変更内容」「テスト」「関連 Issue」などを埋めた説明文を作る。機械的に集められる情報（コミット一覧、変更ファイル、Issue 番号）はスクリプトが埋め、変更の意図・レビュー観点・影響範囲は Claude が差分を読んで書く。

## 使うタイミング
- PR 作成前
- `/pr-description [--base main]`

## 手順
1. 下記スクリプトを `scripts/pr_description.py` として実行し、テンプレートに沿った下書きを得る（テンプレートがなければ既定テンプレート）。
2. Claude が `git diff <base>...HEAD` を読み、`TODO` の箇所を書く。
   - 概要: なぜこの変更が必要か（What より Why）
   - レビュー観点: 特に見てほしい箇所、判断に迷った点
   - 影響範囲・リスク、スクリーンショットが必要な UI 変更の有無
3. テンプレートのチェックボックスは、確認できたものだけチェックする。未確認の項目を勝手にチェックしない。
4. 完成した本文を提示する。`gh pr create` 等の実行はユーザーの確認後に行う。

## 設計（OOP）
```mermaid
classDiagram
    class GitClient {+commits(base) +changed_files(base) +branch()}
    class PrContext {+branch +commits +files +issues}
    class PrTemplate {+sections +load(repo)$ +default()$}
    class Section {+heading +body}
    class SectionFiller {<<abstract>> +supports(heading) bool +fill(section, ctx) str}
    SectionFiller <|-- SummaryFiller
    SectionFiller <|-- ChangesFiller
    SectionFiller <|-- TestingFiller
    SectionFiller <|-- IssueFiller
    PrDescriptionBuilder --> PrTemplate
    PrDescriptionBuilder o-- SectionFiller
    PrDescriptionBuilder --> PrContext
    PrTemplate o-- Section
```
- 見出し名（日本語・英語の揺れ）と Filler の対応を `supports()` で判定する **Strategy**。どの Filler にも該当しない見出しはテンプレートの本文をそのまま残す。
- `GitClient` を注入可能にし、テストではフェイクで差し替える。

## 実装（補助スクリプト: scripts/pr_description.py）
```python
#!/usr/bin/env python3
"""pr-description 補助スクリプト: PR テンプレートに沿って説明文の下書きを作る。"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path

__version__ = "1.0.0"
TEMPLATE_CANDIDATES = (
    ".github/pull_request_template.md",
    ".github/PULL_REQUEST_TEMPLATE.md",
    "docs/pull_request_template.md",
    "pull_request_template.md",
    ".github/PULL_REQUEST_TEMPLATE/default.md",
)
DEFAULT_TEMPLATE = """## 概要

## 変更内容

## テスト

## 関連 Issue

## レビュー観点
"""


class GitClient:
    def __init__(self, repo: Path) -> None:
        self.repo = repo

    def _git(self, *args: str) -> str:
        return subprocess.run(
            ["git", *args], cwd=self.repo, capture_output=True, text=True, check=True
        ).stdout

    def branch(self) -> str:
        return self._git("rev-parse", "--abbrev-ref", "HEAD").strip()

    def commits(self, base: str) -> list[str]:
        return [
            l
            for l in self._git("log", f"{base}..HEAD", "--no-merges", "--format=%s").splitlines()
            if l
        ]

    def changed_files(self, base: str) -> list[tuple[str, str]]:
        rows = []
        for line in self._git("diff", "--name-status", f"{base}...HEAD").splitlines():
            parts = line.split("\t")
            if len(parts) >= 2:
                rows.append((parts[0][0], parts[-1]))
        return rows


@dataclass(frozen=True)
class PrContext:
    branch: str
    commits: list[str]
    files: list[tuple[str, str]]

    @property
    def issues(self) -> list[str]:
        text = " ".join([self.branch, *self.commits])
        keys = re.findall(r"\b[A-Z][A-Z0-9]+-\d+\b", text)  # Jira 形式: PROJ-123
        numbers = [f"#{n}" for n in re.findall(r"(?<![\w-])#(\d+)\b", text)]  # GitHub 形式: #123
        return list(dict.fromkeys(keys + numbers))


@dataclass
class Section:
    heading: str
    body: str = ""


@dataclass
class PrTemplate:
    preamble: str
    sections: list[Section] = field(default_factory=list)

    @classmethod
    def parse(cls, text: str) -> PrTemplate:
        text = re.sub(r"<!--.*?-->", "", text, flags=re.DOTALL)  # 記入ガイドのコメントは除去
        parts = re.split(r"^(#{1,3} .+)$", text, flags=re.MULTILINE)
        tpl = cls(parts[0].strip())
        for i in range(1, len(parts), 2):
            tpl.sections.append(
                Section(parts[i].strip(), parts[i + 1].strip() if i + 1 < len(parts) else "")
            )
        return tpl

    @classmethod
    def load(cls, repo: Path) -> PrTemplate:
        for candidate in TEMPLATE_CANDIDATES:
            path = repo / candidate
            if path.exists():
                return cls.parse(path.read_text(encoding="utf-8"))
        return cls.parse(DEFAULT_TEMPLATE)


class SectionFiller(ABC):
    keywords: tuple[str, ...]

    def supports(self, heading: str) -> bool:
        return any(k in heading.lower() for k in self.keywords)

    @abstractmethod
    def fill(self, section: Section, ctx: PrContext) -> str: ...


class SummaryFiller(SectionFiller):
    keywords = ("概要", "summary", "description", "背景", "why", "目的")

    def fill(self, section: Section, ctx: PrContext) -> str:
        return "TODO: なぜこの変更が必要か（背景・目的）を 2〜3 文で"


class ChangesFiller(SectionFiller):
    keywords = ("変更", "changes", "what", "内容")

    def fill(self, section: Section, ctx: PrContext) -> str:
        labels = {"A": "追加", "M": "変更", "D": "削除", "R": "移動"}
        commits = "\n".join(f"- {c}" for c in ctx.commits) or "- （コミットなし）"
        files = "\n".join(f"- {labels.get(s, s)}: `{p}`" for s, p in ctx.files[:30])
        more = f"\n- ほか {len(ctx.files) - 30} ファイル" if len(ctx.files) > 30 else ""
        return f"{commits}\n\n<details><summary>変更ファイル（{len(ctx.files)}）</summary>\n\n{files}{more}\n</details>"


class TestingFiller(SectionFiller):
    keywords = ("テスト", "test", "動作確認", "確認方法", "how to")

    def fill(self, section: Section, ctx: PrContext) -> str:
        test_files = [
            p
            for _, p in ctx.files
            if re.search(r"(^|/)(tests?|__tests__)/|test_|\.(test|spec)\.", p)
        ]
        added = (
            "\n".join(f"- `{p}`" for p in test_files)
            or "- テストファイルの変更なし（TODO: 理由または手動確認手順）"
        )
        keep = (
            f"\n\n{section.body}" if "- [" in section.body else ""
        )  # テンプレートのチェックリストは保持
        return f"変更・追加したテスト:\n{added}{keep}"


class IssueFiller(SectionFiller):
    keywords = ("issue", "関連", "related", "ticket", "チケット")

    def fill(self, section: Section, ctx: PrContext) -> str:
        return "\n".join(f"- {i}" for i in ctx.issues) or "- TODO: 関連 Issue（なければ「なし」）"


class PrDescriptionBuilder:
    def __init__(self, fillers: list[SectionFiller]) -> None:
        self.fillers = fillers

    def build(self, template: PrTemplate, ctx: PrContext) -> str:
        out = [template.preamble] if template.preamble else []
        for section in template.sections:
            filler = next((f for f in self.fillers if f.supports(section.heading)), None)
            body = filler.fill(section, ctx) if filler else (section.body or "TODO")
            out.append(f"{section.heading}\n\n{body}")
        return "\n\n".join(out) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", default="main")
    parser.add_argument("--repo", type=Path, default=Path("."))
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    git = GitClient(args.repo)
    try:
        ctx = PrContext(git.branch(), git.commits(args.base), git.changed_files(args.base))
    except subprocess.CalledProcessError as exc:
        print(f"git の実行に失敗: {exc.stderr.strip()}", file=sys.stderr)
        return 2
    builder = PrDescriptionBuilder(
        [SummaryFiller(), ChangesFiller(), TestingFiller(), IssueFiller()]
    )
    print(builder.build(PrTemplate.load(args.repo), ctx))
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

## 出力フォーマット
- PR テンプレートの見出し構成そのままの Markdown（テンプレートがなければ既定の 5 見出し）
- PR タイトル案（Conventional Commits 形式、72 文字以内）を冒頭に添える

## 制約・注意
- 見出しの判定はキーワード一致。独自の見出し名はテンプレート本文を残して `TODO` 扱いになる。
- Issue 番号はブランチ名・コミット件名から抽出（`#123` / `PROJ-123`）。誤検出がありうるため Claude が確認する。
- `gh pr create` などの外部送信はユーザーの確認なしに実行しない。

## バージョン管理（SemVer）
- MAJOR: 既定テンプレート・出力構成の非互換変更
- MINOR: Filler（見出し対応）の追加
- PATCH: 抽出・判定ロジックの修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-10-13 | 初版（記事の概要から推測して実装） |
