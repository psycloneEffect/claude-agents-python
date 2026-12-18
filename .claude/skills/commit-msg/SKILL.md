---
name: commit-msg
description: ステージ済みの変更内容から Conventional Commits 規約に沿ったコミットメッセージを生成する。「コミットメッセージ作って」「/commit-msg」で使用。
metadata:
  version: "1.0.0"
---

# commit-msg

## 概要
`git diff --cached` の変更ファイルからコミット種別（feat / fix / docs / test / ci / build / refactor / chore）とスコープを推定し、規約に沿ったメッセージの枠を作る。件名の「何を・なぜ」は Claude が差分本文を読んで書く。生成したメッセージは規約チェックを通してから提示する。

## 使うタイミング
- コミット直前
- `/commit-msg`

## 手順
1. ステージ済みの変更がなければ、その旨を伝えて終了する（勝手に `git add` しない）。
2. 下記スクリプトを `scripts/commit_msg.py` として実行し、推定種別・スコープ・テンプレートを得る。
3. Claude が `git diff --cached` を読み、以下を書く。
   - 件名: 命令形・現在形、何をしたか（72 文字以内、末尾に句点なし）
   - 本文: なぜ変更したか、代替案を採らなかった理由（必要な場合のみ）
   - 破壊的変更があれば `!` と `BREAKING CHANGE:` フッター
4. 変更が複数の目的を含む場合は、コミット分割を提案する。
5. `--validate "<メッセージ>"` で規約チェックし、メッセージを提示する。**コミットの実行はユーザーが行う。**

## 設計（OOP）
```mermaid
classDiagram
    class StagedChange {+status +path}
    class StagedChangeReader {+read(repo) list~StagedChange~}
    class TypeRule {<<abstract>> +infer(changes) str|None}
    TypeRule <|-- DocsOnlyRule
    TypeRule <|-- TestsOnlyRule
    TypeRule <|-- CiOnlyRule
    TypeRule <|-- BuildOnlyRule
    TypeRule <|-- NewFeatureRule
    class TypeInferer {+infer(changes) str}
    TypeInferer o-- TypeRule
    class CommitMessage {+type +scope +subject +breaking +validate() list~str~ +render() str}
    CommitMsgService --> StagedChangeReader
    CommitMsgService --> TypeInferer
    CommitMsgService --> CommitMessage
```
- **Chain of Responsibility**: 種別推定ルールを優先順に評価し、最初に結論を出したものを採用。どれも該当しなければ Claude の判断に委ねる。
- `CommitMessage` は**値オブジェクト**で、自身の規約検証（`validate`）を持つ。

## 実装（補助スクリプト: scripts/commit_msg.py）
```python
#!/usr/bin/env python3
"""commit-msg 補助スクリプト: ステージ済み変更から Conventional Commits の枠を作り、規約を検証する。"""

from __future__ import annotations

import argparse
import fnmatch
import re
import subprocess
import sys
from abc import ABC, abstractmethod
from collections import Counter
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

__version__ = "1.0.0"
FENCE = "`" * 3  # Markdown のコードフェンス（本ファイルのフェンスを壊さないよう文字列で生成）
ALLOWED_TYPES = (
    "feat",
    "fix",
    "docs",
    "style",
    "refactor",
    "perf",
    "test",
    "build",
    "ci",
    "chore",
    "revert",
)


@dataclass(frozen=True)
class StagedChange:
    status: str  # A / M / D / R
    path: str

    def matches(self, *patterns: str) -> bool:
        name = PurePosixPath(self.path).name
        return any(fnmatch.fnmatch(self.path, p) or fnmatch.fnmatch(name, p) for p in patterns)


class StagedChangeReader:
    def read(self, repo: Path) -> list[StagedChange]:
        out = subprocess.run(
            ["git", "diff", "--cached", "--name-status"],
            cwd=repo,
            capture_output=True,
            text=True,
            check=True,
        ).stdout
        changes = []
        for line in out.splitlines():
            parts = line.split("\t")
            if len(parts) >= 2:
                changes.append(StagedChange(parts[0][0], parts[-1]))
        return changes


class TypeRule(ABC):
    @abstractmethod
    def infer(self, changes: list[StagedChange]) -> str | None: ...


class _AllMatchRule(TypeRule):
    commit_type: str
    patterns: tuple[str, ...]

    def infer(self, changes: list[StagedChange]) -> str | None:
        return (
            self.commit_type
            if changes and all(c.matches(*self.patterns) for c in changes)
            else None
        )


class DocsOnlyRule(_AllMatchRule):
    commit_type, patterns = "docs", ("*.md", "*.rst", "*.adoc", "docs/*", "LICENSE*")


class TestsOnlyRule(_AllMatchRule):
    commit_type, patterns = (
        "test",
        ("tests/*", "test/*", "*_test.*", "*.test.*", "*.spec.*", "test_*.py", "*/__tests__/*"),
    )


class CiOnlyRule(_AllMatchRule):
    commit_type, patterns = (
        "ci",
        (".github/workflows/*", ".gitlab-ci.yml", ".circleci/*", "Jenkinsfile"),
    )


class BuildOnlyRule(_AllMatchRule):
    commit_type, patterns = (
        "build",
        (
            "package.json",
            "*lock*",
            "pyproject.toml",
            "requirements*.txt",
            "Dockerfile",
            "go.mod",
            "go.sum",
            "Makefile",
        ),
    )


class NewFeatureRule(TypeRule):
    """ソースファイルの新規追加を含む場合は feat の可能性が高い（確定ではない）。"""

    def infer(self, changes: list[StagedChange]) -> str | None:
        src = [
            c
            for c in changes
            if c.status == "A" and not c.matches("*.md", "tests/*", "*.test.*", "test_*.py")
        ]
        return "feat" if src else None


class TypeInferer:
    def __init__(self, rules: list[TypeRule]) -> None:
        self.rules = rules

    def infer(self, changes: list[StagedChange]) -> str:
        for rule in self.rules:
            result = rule.infer(changes)
            if result:
                return result
        return "<feat|fix|refactor|perf を差分から判断>"


class ScopeInferer:
    GENERIC_DIRS = {"src", "lib", "app", "pkg", "internal", "packages"}

    def infer(self, changes: list[StagedChange]) -> str | None:
        heads = []
        for c in changes:
            parts = [p for p in PurePosixPath(c.path).parts[:-1] if p not in self.GENERIC_DIRS]
            heads.append(parts[0] if parts else None)
        counter = Counter(h for h in heads if h)
        if not counter:
            return None
        scope, count = counter.most_common(1)[0]
        return scope if count == len(changes) else None  # 複数領域にまたがるならスコープなし


@dataclass(frozen=True)
class CommitMessage:
    type: str
    scope: str | None
    subject: str
    breaking: bool = False
    body: str = ""

    _HEADER = re.compile(
        r"^(?P<type>\w+)(?:\((?P<scope>[\w./-]+)\))?(?P<bang>!)?: (?P<subject>.+)$"
    )

    @classmethod
    def parse(cls, text: str) -> CommitMessage:
        header, _, body = text.strip().partition("\n")
        m = cls._HEADER.match(header)
        if not m:
            raise ValueError("ヘッダーが `type(scope): subject` 形式ではありません")
        breaking = bool(m["bang"]) or "BREAKING CHANGE:" in body
        return cls(m["type"], m["scope"], m["subject"], breaking, body.strip())

    def validate(self) -> list[str]:
        errors = []
        if self.type not in ALLOWED_TYPES:
            errors.append(f"type `{self.type}` は許可リスト外: {', '.join(ALLOWED_TYPES)}")
        if len(self.header) > 72:
            errors.append(f"ヘッダーが {len(self.header)} 文字（推奨 72 以内）")
        if self.subject.endswith((".", "。")):
            errors.append("件名末尾の句点は不要")
        if self.subject[:1].isupper() and self.subject[:1].isascii():
            errors.append("英語の件名は小文字で始める慣習（プロジェクト規約を優先）")
        return errors

    @property
    def header(self) -> str:
        scope = f"({self.scope})" if self.scope else ""
        return f"{self.type}{scope}{'!' if self.breaking else ''}: {self.subject}"

    def render(self) -> str:
        return self.header + (f"\n\n{self.body}" if self.body else "")


class CommitMsgService:
    def __init__(
        self, reader: StagedChangeReader, type_inferer: TypeInferer, scope_inferer: ScopeInferer
    ) -> None:
        self.reader, self.type_inferer, self.scope_inferer = reader, type_inferer, scope_inferer

    def draft(self, repo: Path) -> tuple[list[StagedChange], CommitMessage]:
        changes = self.reader.read(repo)
        msg = CommitMessage(
            self.type_inferer.infer(changes),
            self.scope_inferer.infer(changes),
            "<命令形で何をしたか>",
            body="<なぜ変更したか（必要な場合）>",
        )
        return changes, msg


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path("."))
    parser.add_argument("--validate", metavar="MESSAGE", help="メッセージの規約チェックのみ行う")
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    if args.validate is not None:
        try:
            errors = CommitMessage.parse(args.validate).validate()
        except ValueError as exc:
            errors = [str(exc)]
        print("OK" if not errors else "\n".join(f"- {e}" for e in errors))
        return 0 if not errors else 1
    service = CommitMsgService(
        StagedChangeReader(),
        TypeInferer(
            [DocsOnlyRule(), TestsOnlyRule(), CiOnlyRule(), BuildOnlyRule(), NewFeatureRule()]
        ),
        ScopeInferer(),
    )
    try:
        changes, msg = service.draft(args.repo)
    except subprocess.CalledProcessError as exc:
        print(f"git の実行に失敗: {exc.stderr.strip()}", file=sys.stderr)
        return 2
    if not changes:
        print("ステージされた変更がありません。", file=sys.stderr)
        return 1
    print("## ステージ済み変更")
    print("\n".join(f"- {c.status} {c.path}" for c in changes))
    print(f"\n## テンプレート\n{FENCE}\n{msg.render()}\n{FENCE}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

## 出力フォーマット
```text
feat(auth): add SSO login via OIDC

既存のパスワード認証に加えて、社内 IdP 連携のため OIDC を追加。
```
- 日本語・英語はリポジトリの既存コミット（`git log -20 --oneline`）の言語に合わせる。

## 制約・注意
- 種別推定はファイルパスのみに基づく。`fix` と `refactor` の区別は差分の内容を読まないと判断できない。
- `git commit` は実行しない（ユーザーの確認が必要な操作のため）。
- commitlint 等の設定がリポジトリにある場合は、その規約を優先する。

## バージョン管理（SemVer）
- MAJOR: 許可 type やヘッダー規約の非互換変更
- MINOR: 推定ルールの追加
- PATCH: 推定・検証ロジックの修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-10-13 | 初版（記事の概要から推測して実装） |
