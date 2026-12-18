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
