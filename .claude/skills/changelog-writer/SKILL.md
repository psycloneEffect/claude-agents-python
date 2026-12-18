---
name: changelog-writer
description: コミット履歴（Conventional Commits）から CHANGELOG を作成し、次のセマンティックバージョンを提案する。「CHANGELOG 作って」「リリースノート」「/changelog-writer」で使用。
metadata:
  version: "1.0.0"
---

# changelog-writer

## 概要
前回タグから HEAD までのコミットを Conventional Commits として解析し、Keep a Changelog 形式のセクション（Added / Changed / Fixed / Removed / Security 等）に分類する。同時にコミット種別から次のバージョン（SemVer）を算出する。利用者向けの文章への言い換えは Claude が行う。

## 使うタイミング
- リリース作業、タグ付け前
- `/changelog-writer [--from v1.2.0] [--to HEAD]`

## 手順
1. 下記スクリプトを `scripts/changelog_writer.py` として実行する（`--from` 省略時は最新タグ）。
2. 出力の「次バージョン案」を確認する。`BREAKING CHANGE` / `!` があれば MAJOR。
3. Claude が各項目を **利用者視点の文章** に書き換える（内部リファクタリングなど利用者に無関係な項目は除外を提案）。
4. 規約外のコミット（「Unclassified」）は内容を読んで適切なセクションに振り分ける。
5. 既存 `CHANGELOG.md` の `## [Unreleased]` 直下に挿入し、差分を提示する。タグ作成は行わない（ユーザーが実施）。

## 設計（OOP）
```mermaid
classDiagram
    class SemVer {+major +minor +patch +parse(s)$ +bump(Bump) SemVer}
    class Commit {+sha +type +scope +subject +breaking +parse(sha, msg)$}
    class GitLog {+latest_tag() +commits(from, to)}
    class VersionPolicy {+decide(commits) Bump}
    class ChangelogRenderer {+render(version, commits) str}
    GitLog --> Commit
    VersionPolicy --> Commit
    SemVer --> Bump
    ChangelogRenderer --> Commit
```
- `SemVer` は**値オブジェクト**（不変・比較可能）。バージョン計算ロジックをここに閉じ込める。
- 1.0.0 未満では破壊的変更を MINOR として扱う（SemVer 仕様 4 項の慣習に従うオプション）。

## 実装（補助スクリプト: scripts/changelog_writer.py）
```python
#!/usr/bin/env python3
"""changelog-writer 補助スクリプト: Conventional Commits から CHANGELOG 草案と次バージョンを生成する。"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from dataclasses import dataclass
from datetime import date
from enum import IntEnum
from functools import total_ordering
from pathlib import Path

__version__ = "1.0.0"


class Bump(IntEnum):
    NONE = 0
    PATCH = 1
    MINOR = 2
    MAJOR = 3


@total_ordering
@dataclass(frozen=True)
class SemVer:
    major: int
    minor: int
    patch: int
    prefix: str = "v"

    _RE = re.compile(
        r"^(?P<prefix>v?)(?P<major>0|[1-9]\d*)\.(?P<minor>0|[1-9]\d*)\.(?P<patch>0|[1-9]\d*)"
    )

    @classmethod
    def parse(cls, text: str) -> SemVer:
        m = cls._RE.match(text.strip())
        if not m:
            raise ValueError(f"SemVer ではありません: {text}")
        return cls(int(m["major"]), int(m["minor"]), int(m["patch"]), m["prefix"])

    def bump(self, kind: Bump) -> SemVer:
        if kind is Bump.MAJOR and self.major == 0:
            kind = Bump.MINOR  # 0.x 系では破壊的変更を MINOR で表現する慣習
        if kind is Bump.MAJOR:
            return SemVer(self.major + 1, 0, 0, self.prefix)
        if kind is Bump.MINOR:
            return SemVer(self.major, self.minor + 1, 0, self.prefix)
        if kind is Bump.PATCH:
            return SemVer(self.major, self.minor, self.patch + 1, self.prefix)
        return self

    def __lt__(self, other: SemVer) -> bool:
        return (self.major, self.minor, self.patch) < (other.major, other.minor, other.patch)

    def __str__(self) -> str:
        return f"{self.prefix}{self.major}.{self.minor}.{self.patch}"


@dataclass(frozen=True)
class Commit:
    sha: str
    type: str
    scope: str | None
    subject: str
    breaking: bool

    _HEADER = re.compile(r"^(?P<type>\w+)(?:\((?P<scope>[^)]+)\))?(?P<bang>!)?:\s*(?P<subject>.+)$")

    @classmethod
    def parse(cls, sha: str, message: str) -> Commit:
        header, _, body = message.partition("\n")
        m = cls._HEADER.match(header.strip())
        breaking = bool(re.search(r"^BREAKING[ -]CHANGE:", body, re.MULTILINE))
        if not m:
            return cls(sha, "unclassified", None, header.strip(), breaking)
        return cls(sha, m["type"].lower(), m["scope"], m["subject"], breaking or bool(m["bang"]))


class GitLog:
    _SEP, _END = "\x1f", "\x1e"

    def __init__(self, repo: Path) -> None:
        self.repo = repo

    def _git(self, *args: str) -> str:
        return subprocess.run(
            ["git", *args], cwd=self.repo, capture_output=True, text=True, check=True
        ).stdout

    def latest_tag(self) -> str | None:
        try:
            return self._git("describe", "--tags", "--abbrev=0").strip() or None
        except subprocess.CalledProcessError:
            return None

    def commits(self, start: str | None, end: str) -> list[Commit]:
        rng = f"{start}..{end}" if start else end
        raw = self._git("log", rng, "--no-merges", f"--format=%h{self._SEP}%B{self._END}")
        out = []
        for entry in filter(str.strip, raw.split(self._END)):
            sha, _, msg = entry.strip().partition(self._SEP)
            out.append(Commit.parse(sha, msg))
        return out


class VersionPolicy:
    MINOR_TYPES = {"feat"}
    PATCH_TYPES = {"fix", "perf", "revert"}

    def decide(self, commits: list[Commit]) -> Bump:
        def level(c: Commit) -> Bump:
            if c.breaking:
                return Bump.MAJOR
            if c.type in self.MINOR_TYPES:
                return Bump.MINOR
            return Bump.PATCH if c.type in self.PATCH_TYPES else Bump.NONE

        return max((level(c) for c in commits), default=Bump.NONE)


class ChangelogRenderer:
    SECTIONS = {
        "feat": "Added",
        "fix": "Fixed",
        "perf": "Changed",
        "refactor": "Changed",
        "revert": "Removed",
        "security": "Security",
        "docs": "Documentation",
        "deps": "Changed",
    }
    ORDER = [
        "Breaking Changes",
        "Added",
        "Changed",
        "Fixed",
        "Removed",
        "Security",
        "Documentation",
        "Unclassified",
    ]

    def render(self, version: SemVer, commits: list[Commit], today: date) -> str:
        groups: dict[str, list[str]] = {}
        for c in commits:
            if c.type in {"chore", "ci", "test", "style", "build"} and not c.breaking:
                continue  # 利用者に無関係な種別
            section = (
                "Breaking Changes" if c.breaking else self.SECTIONS.get(c.type, "Unclassified")
            )
            scope = f"**{c.scope}**: " if c.scope else ""
            groups.setdefault(section, []).append(f"- {scope}{c.subject} ({c.sha})")
        lines = [f"## [{str(version).lstrip('v')}] - {today.isoformat()}"]
        for name in self.ORDER:
            if name in groups:
                lines += ["", f"### {name}", *groups[name]]
        return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--from", dest="start")
    parser.add_argument("--to", dest="end", default="HEAD")
    parser.add_argument("--repo", type=Path, default=Path("."))
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    log = GitLog(args.repo)
    start = args.start or log.latest_tag()
    try:
        current = SemVer.parse(start) if start else SemVer(0, 0, 0)
    except ValueError:
        print(f"基準 {start} は SemVer 形式ではないため 0.0.0 として計算します", file=sys.stderr)
        current = SemVer(0, 0, 0)
    commits = log.commits(start, args.end)
    bump = VersionPolicy().decide(commits)
    nxt = current.bump(bump)
    print(
        f"<!-- 現在: {current} / 判定: {bump.name} / 次バージョン案: {nxt} / コミット {len(commits)} 件 -->"
    )
    print(ChangelogRenderer().render(nxt, commits, date.today()))
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

## 出力フォーマット
Keep a Changelog 準拠:
```markdown
## [1.3.0] - 2026-10-13
### Added
- **auth**: SSO ログインに対応 (a1b2c3d)
### Fixed
- ...
```

## 制約・注意
- Conventional Commits に従っていないリポジトリでは「Unclassified」が多くなる。Claude が内容から分類する。
- 次バージョンは**提案**。最終決定とタグ付けはユーザーが行う。
- プレリリース（`-rc.1` 等）は v1.0.0 では非対応。

## バージョン管理（SemVer）
- MAJOR: 出力形式（Keep a Changelog 以外への変更）や CLI の非互換変更
- MINOR: プレリリース対応などの機能追加
- PATCH: パース不具合の修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-10-13 | 初版（記事の概要から推測して実装） |
