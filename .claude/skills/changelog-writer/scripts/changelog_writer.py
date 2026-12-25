#!/usr/bin/env python3
"""changelog-writer helper script: drafts a CHANGELOG and suggests the next version from Conventional Commits."""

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
            raise ValueError(f"Not SemVer: {text}")
        return cls(int(m["major"]), int(m["minor"]), int(m["patch"]), m["prefix"])

    def bump(self, kind: Bump) -> SemVer:
        if kind is Bump.MAJOR and self.major == 0:
            kind = Bump.MINOR  # By convention, 0.x versions express breaking changes as MINOR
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
                continue  # Types that don't concern users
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
        print(f"The base {start} is not SemVer, so 0.0.0 is used instead", file=sys.stderr)
        current = SemVer(0, 0, 0)
    commits = log.commits(start, args.end)
    bump = VersionPolicy().decide(commits)
    nxt = current.bump(bump)
    print(
        f"<!-- Current: {current} / Bump: {bump.name} / Suggested next version: {nxt} / Commits: {len(commits)} -->"
    )
    print(ChangelogRenderer().render(nxt, commits, date.today()))
    return 0


if __name__ == "__main__":
    sys.exit(main())
