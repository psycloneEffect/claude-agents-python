#!/usr/bin/env python3
"""readme-update 補助スクリプト: 変更ファイルから README の更新が必要なセクションを特定する。"""

from __future__ import annotations

import argparse
import fnmatch
import re
import subprocess
import sys
from abc import ABC
from dataclasses import dataclass
from pathlib import Path

__version__ = "1.0.0"


class GitClient:
    def __init__(self, repo: Path) -> None:
        self.repo = repo

    def changed_files(self, base: str) -> list[str]:
        result = subprocess.run(
            ["git", "diff", "--name-only", f"{base}...HEAD"],
            cwd=self.repo,
            capture_output=True,
            text=True,
            check=True,
        )
        return [l for l in result.stdout.splitlines() if l]


@dataclass(frozen=True)
class Section:
    title: str
    line: int


class ReadmeDocument:
    def __init__(self, path: Path) -> None:
        self.path = path
        text = path.read_text(encoding="utf-8") if path.exists() else ""
        self.sections = [
            Section(m.group(2).strip(), text[: m.start()].count("\n") + 1)
            for m in re.finditer(r"^(#{1,6})\s+(.+)$", text, re.MULTILINE)
        ]

    def find(self, keywords: tuple[str, ...]) -> Section | None:
        return next(
            (s for s in self.sections if any(k.lower() in s.title.lower() for k in keywords)), None
        )


class ImpactRule(ABC):
    patterns: tuple[str, ...]
    keywords: tuple[str, ...]
    reason: str

    def matches(self, path: str) -> bool:
        name = Path(path).name
        return any(fnmatch.fnmatch(path, p) or fnmatch.fnmatch(name, p) for p in self.patterns)


class DependencyImpact(ImpactRule):
    patterns = (
        "package.json",
        "pyproject.toml",
        "requirements*.txt",
        "go.mod",
        "Gemfile",
        "Cargo.toml",
        ".nvmrc",
        ".python-version",
        ".tool-versions",
    )
    keywords = ("install", "インストール", "requirement", "必要", "setup", "セットアップ", "前提")
    reason = "依存関係・ランタイムバージョンの変更"


class EnvImpact(ImpactRule):
    patterns = (".env.example", ".env.sample", "*.env.example", "config/*.yml", "settings.py")
    keywords = ("config", "設定", "environment", "環境変数")
    reason = "設定項目・環境変数の変更"


class CliImpact(ImpactRule):
    patterns = ("*cli*", "*/commands/*", "bin/*", "*__main__.py")
    keywords = ("usage", "使い方", "cli", "command", "コマンド")
    reason = "CLI・コマンドの変更"


class ScriptImpact(ImpactRule):
    patterns = ("Makefile", "justfile", "Taskfile.yml", "scripts/*")
    keywords = ("development", "開発", "script", "test", "テスト", "build", "ビルド")
    reason = "開発用スクリプトの変更"


class DockerImpact(ImpactRule):
    patterns = ("Dockerfile", "docker-compose*.yml", "compose*.yaml", "compose*.yml")
    keywords = ("docker", "コンテナ", "deploy", "デプロイ", "起動")
    reason = "コンテナ構成の変更"


@dataclass(frozen=True)
class PlanItem:
    rule: str
    reason: str
    files: tuple[str, ...]
    section: Section | None


class ReadmeUpdatePlanner:
    def __init__(self, git: GitClient, readme: ReadmeDocument, rules: list[ImpactRule]) -> None:
        self.git, self.readme, self.rules = git, readme, rules

    def plan(self, base: str) -> list[PlanItem]:
        changed = self.git.changed_files(base)
        items = []
        for rule in self.rules:
            files = tuple(f for f in changed if rule.matches(f))
            if files:
                items.append(
                    PlanItem(
                        type(rule).__name__, rule.reason, files, self.readme.find(rule.keywords)
                    )
                )
        return items


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", default="main")
    parser.add_argument("--repo", type=Path, default=Path("."))
    parser.add_argument("--readme", default="README.md")
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    planner = ReadmeUpdatePlanner(
        GitClient(args.repo),
        ReadmeDocument(args.repo / args.readme),
        [DependencyImpact(), EnvImpact(), CliImpact(), ScriptImpact(), DockerImpact()],
    )
    try:
        items = planner.plan(args.base)
    except subprocess.CalledProcessError as exc:
        print(f"git の実行に失敗: {exc.stderr.strip()}", file=sys.stderr)
        return 2
    if not items:
        print(
            "README に影響しそうな変更は検出されませんでした（コード本体の機能追加は Claude が別途判断）。"
        )
        return 0
    print("| 影響 | 変更ファイル | README の該当セクション |\n|---|---|---|")
    for it in items:
        sec = (
            f"{it.section.title}（L{it.section.line}）"
            if it.section
            else "**該当なし → 追加を検討**"
        )
        print(f"| {it.reason} | {', '.join(it.files)} | {sec} |")
    return 0


if __name__ == "__main__":
    sys.exit(main())
