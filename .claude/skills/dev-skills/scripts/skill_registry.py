#!/usr/bin/env python3
"""dev-skills helper script: lists the skills and checks their consistency (names, SemVer, script versions)."""

from __future__ import annotations

import argparse
import re
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path

__version__ = "1.0.0"
HUB_NAME = "dev-skills"


@dataclass(frozen=True, order=True)
class SemVer:
    major: int
    minor: int
    patch: int

    _RE = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")

    @classmethod
    def parse(cls, text: str) -> SemVer:
        m = cls._RE.match(text.strip())
        if not m:
            raise ValueError(f"Not SemVer (MAJOR.MINOR.PATCH): {text!r}")
        return cls(*map(int, m.groups()))

    def __str__(self) -> str:
        return f"{self.major}.{self.minor}.{self.patch}"


@dataclass(frozen=True)
class SkillManifest:
    directory: Path
    name: str
    description: str
    version: str
    script_versions: dict[str, str] = field(default_factory=dict)

    _FRONTMATTER = re.compile(r"\A---\n(.*?)\n---\n", re.DOTALL)

    @classmethod
    def load(cls, directory: Path) -> SkillManifest:
        text = (directory / "SKILL.md").read_text(encoding="utf-8")
        m = cls._FRONTMATTER.match(text)
        fm = m.group(1) if m else ""

        def field_of(key: str) -> str:
            hit = re.search(rf"^\s*{key}:\s*(.+)$", fm, re.MULTILINE)
            return hit.group(1).strip().strip("'\"") if hit else ""

        scripts = {}
        for py in sorted((directory / "scripts").glob("*.py")):
            hit = re.search(
                r"^__version__\s*=\s*[\"']([^\"']+)", py.read_text(encoding="utf-8"), re.MULTILINE
            )
            scripts[py.name] = hit.group(1) if hit else ""
        return cls(
            directory, field_of("name"), field_of("description"), field_of("version"), scripts
        )


class SkillRegistry:
    def __init__(self, manifests: list[SkillManifest]) -> None:
        self.manifests = sorted(manifests, key=lambda m: m.name)

    @classmethod
    def discover(cls, root: Path) -> SkillRegistry:
        return cls(
            [SkillManifest.load(d) for d in sorted(root.iterdir()) if (d / "SKILL.md").is_file()]
        )

    def get(self, name: str) -> SkillManifest | None:
        return next((m for m in self.manifests if m.name == name), None)

    def children(self) -> list[SkillManifest]:
        return [m for m in self.manifests if m.name != HUB_NAME]


class ManifestRule(ABC):
    @abstractmethod
    def check(self, m: SkillManifest) -> list[str]: ...


class NameRule(ManifestRule):
    """The name matches the directory name and uses only lowercase letters, digits and hyphens (64 characters or fewer)."""

    _RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")

    def check(self, m: SkillManifest) -> list[str]:
        errors = []
        if m.name != m.directory.name:
            errors.append(f"name `{m.name}` does not match the directory name `{m.directory.name}`")
        if not self._RE.match(m.name) or len(m.name) > 64:
            errors.append(f"name `{m.name}` must use lowercase letters, digits and hyphens, and be 64 characters or fewer")
        return errors


class DescriptionRule(ManifestRule):
    def __init__(self, max_len: int = 1024) -> None:
        self.max_len = max_len

    def check(self, m: SkillManifest) -> list[str]:
        if not m.description:
            return ["description is missing (the skill will not be selected automatically)"]
        return (
            [f"description is {len(m.description)} characters long (limit {self.max_len})"]
            if len(m.description) > self.max_len
            else []
        )


class SemVerRule(ManifestRule):
    def check(self, m: SkillManifest) -> list[str]:
        try:
            SemVer.parse(m.version)
            return []
        except ValueError as exc:
            return [f"metadata.version: {exc}"]


class ScriptVersionSyncRule(ManifestRule):
    """A helper script's __version__ must match the version in SKILL.md (so that neither is raised alone)."""

    def check(self, m: SkillManifest) -> list[str]:
        return [
            f"__version__ {v or '(none)'} in scripts/{name} does not match {m.version} in SKILL.md"
            for name, v in m.script_versions.items()
            if v != m.version
        ]


class RegistryAuditor:
    def __init__(self, rules: list[ManifestRule]) -> None:
        self.rules = rules

    def audit(self, registry: SkillRegistry) -> dict[str, list[str]]:
        result = {
            m.name or m.directory.name: [e for r in self.rules for e in r.check(m)]
            for m in registry.manifests
        }
        return {k: v for k, v in result.items() if v}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["list", "audit"], nargs="?", default="list")
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parents[2],
        help="skills directory (default: two levels above this script)",
    )
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    registry = SkillRegistry.discover(args.root)
    if args.command == "list":
        print("| Skill | Version | Scripts |\n|---|---|---|")
        for m in registry.manifests:
            print(f"| `{m.name}` | {m.version} | {', '.join(m.script_versions) or '-'} |")
        print(
            f"\nTotal: {len(registry.manifests)} skills ({len(registry.children())} child skills)",
            file=sys.stderr,
        )
        return 0
    problems = RegistryAuditor(
        [NameRule(), DescriptionRule(), SemVerRule(), ScriptVersionSyncRule()]
    ).audit(registry)
    if not problems:
        print(f"OK: all {len(registry.manifests)} skills are consistent.")
        return 0
    for name, errors in problems.items():
        print(f"## {name}\n" + "\n".join(f"- {e}" for e in errors))
    return 1


if __name__ == "__main__":
    sys.exit(main())
