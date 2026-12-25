---
name: type-strengthen
description: Strengthens TypeScript types (removing any, adding type guards, checking strict settings). Use for "make the types stricter", "get rid of any" or "/type-strengthen".
metadata:
  version: "1.0.0"
---

# type-strengthen

## Overview
Detects `any`, `as any`, `@ts-ignore`, non-null assertions (`!`) and exported functions without return types in TypeScript code, and audits the strict options in `tsconfig.json`. Claude designs the replacement types (`unknown` + type guards, generics, discriminated unions) from the implementation and where it is used.

## When to use
- Raising the level of type safety, preparing to enable `strict`, preventing runtime errors
- `/type-strengthen [path]`

## Steps
1. Run the script below as `scripts/type_strengthen.py` to get the weak types and the tsconfig audit.
2. Claude decides how to replace each one.
   - External input (API responses, JSON.parse): `unknown` + a type guard, or schema validation (Zod, etc.)
   - General-purpose functions: generics
   - State branches: discriminated unions + an exhaustiveness check (`never`)
3. After the change, run `tsc --noEmit` and confirm there are no new type errors (ask the user if it can't be run in their environment).
4. For projects without strict, propose a plan that enables options one at a time instead of all at once.

## Design (OOP)
```mermaid
classDiagram
    class TsSource {+path +lines +code_lines()}
    class TypeRule {<<abstract>> +id +check(TsSource) list~Weakness~}
    TypeRule <|-- ExplicitAnyRule
    TypeRule <|-- AnyAssertionRule
    TypeRule <|-- TsIgnoreRule
    TypeRule <|-- NonNullAssertionRule
    TypeRule <|-- MissingReturnTypeRule
    class TsConfigAuditor {+audit(path) list~str~}
    TypeStrengthenAnalyzer o-- TypeRule
    TypeStrengthenAnalyzer --> TsConfigAuditor
```
- `TsSource.code_lines()` provides lines without comments and string literals, so false positives are reduced for every rule in one place.
- The tsconfig audit is a separate class (it changes for different reasons than source analysis).

## Implementation (helper script: scripts/type_strengthen.py)
```python
#!/usr/bin/env python3
"""type-strengthen helper script: audits weak types in TypeScript and the strict settings in tsconfig."""

from __future__ import annotations

import argparse
import json
import re
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass
from pathlib import Path

__version__ = "1.0.0"


@dataclass(frozen=True)
class Weakness:
    rule_id: str
    path: Path
    line: int
    snippet: str
    advice: str


class TsSource:
    _STRING = re.compile(r"(['\"`])(?:\\.|(?!\1).)*\1")

    def __init__(self, path: Path) -> None:
        self.path = path
        self.lines = path.read_text(encoding="utf-8").splitlines()

    def code_lines(self) -> list[tuple[int, str, str]]:
        """Returns (line number, line without strings and comments, original line). Block comments are removed too."""
        out, in_block = [], False
        for no, raw in enumerate(self.lines, 1):
            line = raw
            if in_block:
                end = line.find("*/")
                if end < 0:
                    continue
                line, in_block = line[end + 2 :], False
            line = re.sub(r"/\*.*?\*/", "", line)
            if "/*" in line:
                line, in_block = line[: line.find("/*")], True
            line = self._STRING.sub('""', line)
            out.append((no, line, raw))
        return out


class TypeRule(ABC):
    rule_id: str
    advice: str

    @abstractmethod
    def check(self, src: TsSource) -> list[Weakness]: ...

    def _w(self, src: TsSource, no: int, raw: str) -> Weakness:
        return Weakness(self.rule_id, src.path, no, raw.strip()[:80], self.advice)


class RegexTypeRule(TypeRule):
    pattern: re.Pattern[str]
    use_comments: bool = False  # If True, match against the original line, comments included

    def check(self, src: TsSource) -> list[Weakness]:
        if self.use_comments:
            return [
                self._w(src, no, raw)
                for no, raw in enumerate(src.lines, 1)
                if self.pattern.search(raw)
            ]
        return [
            self._w(src, no, raw)
            for no, code, raw in src.code_lines()
            if self.pattern.search(code.split("//")[0])
        ]


class ExplicitAnyRule(RegexTypeRule):
    rule_id, pattern = (
        "TS001",
        re.compile(r"(:\s*any\b|<any>|\bany\[\]|Array<any>|Record<[^,>]+,\s*any>)"),
    )
    advice = "Use unknown + a type guard, or generics"


class AnyAssertionRule(RegexTypeRule):
    rule_id, pattern = "TS002", re.compile(r"\bas\s+any\b|\bas\s+unknown\s+as\b")
    advice = "A type assertion bypasses checking. Implement a type guard (x is T)"


class TsIgnoreRule(RegexTypeRule):
    rule_id, pattern, use_comments = "TS003", re.compile(r"@ts-(ignore|nocheck)"), True
    advice = "Change to @ts-expect-error + a comment with the reason, and fix the underlying type"


class NonNullAssertionRule(RegexTypeRule):
    rule_id, pattern = "TS004", re.compile(r"[\w)\]]!(?=[.\[(;,)\s])(?!=)")
    advice = "Non-null assertion. Narrow with an early return or optional chaining"


class MissingReturnTypeRule(RegexTypeRule):
    rule_id = "TS005"
    pattern = re.compile(
        r"^\s*export\s+(?:default\s+)?(?:async\s+)?function\s+\w*\s*(?:<[^>]*>)?\([^)]*\)\s*\{"
    )
    advice = "Declare the return type of exported functions (prevents unintended changes to the public interface)"


class TsConfigAuditor:
    REQUIRED = {
        "strict": True,
        "noUncheckedIndexedAccess": True,
        "noImplicitOverride": True,
        "exactOptionalPropertyTypes": True,
        "noFallthroughCasesInSwitch": True,
    }

    def audit(self, path: Path) -> list[str]:
        if not path.exists():
            return [f"{path} was not found"]
        text = re.sub(r"(?<![:\"])//.*$", "", path.read_text(encoding="utf-8"), flags=re.MULTILINE)
        text = re.sub(r"/\*.*?\*/", "", text, flags=re.DOTALL)
        text = re.sub(r",(\s*[}\]])", r"\1", text)  # Trailing commas
        try:
            options = json.loads(text).get("compilerOptions", {})
        except json.JSONDecodeError as exc:
            return [f"Cannot parse the tsconfig (check it by hand, including what it extends): {exc}"]
        return [
            f"`{k}` is unset or false (recommended: true)"
            for k, v in self.REQUIRED.items()
            if options.get(k) is not v
        ]


class TypeStrengthenAnalyzer:
    def __init__(self, rules: list[TypeRule]) -> None:
        self.rules = rules

    def analyze(self, root: Path) -> list[Weakness]:
        files = (
            [root]
            if root.is_file()
            else sorted(
                p
                for p in root.rglob("*")
                if p.suffix in (".ts", ".tsx")
                and not p.name.endswith(".d.ts")
                and not {"node_modules", "dist", "build", ".git"} & set(p.parts)
            )
        )
        out: list[Weakness] = []
        for f in files:
            src = TsSource(f)
            for rule in self.rules:
                out.extend(rule.check(src))
        return sorted(out, key=lambda w: (str(w.path), w.line))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path, nargs="?", default=Path("."))
    parser.add_argument("--tsconfig", type=Path, default=Path("tsconfig.json"))
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    rules = [
        ExplicitAnyRule(),
        AnyAssertionRule(),
        TsIgnoreRule(),
        NonNullAssertionRule(),
        MissingReturnTypeRule(),
    ]
    weaknesses = TypeStrengthenAnalyzer(rules).analyze(args.target)
    print("## tsconfig audit")
    print("\n".join(f"- {m}" for m in TsConfigAuditor().audit(args.tsconfig)) or "- No problems")
    print("\n## Weak types\n| Location | Rule | Code | Approach |\n|---|---|---|---|")
    for w in weaknesses:
        snippet = w.snippet.replace("|", r"\|")
        print(f"| {w.path}:{w.line} | {w.rule_id} | `{snippet}` | {w.advice} |")
    print(f"\nTotal: {len(weaknesses)}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

## Output format
```markdown
## Type strengthening report
### tsconfig audit
### Weak types (count per rule)
### Suggested fixes
| Location | Before | After | Impact |
### Plan for enabling strict step by step (if not enabled)
```

## Constraints and notes
- It's based on regular expressions, so generics and complex syntax can cause false positives. For full coverage, also use lint rules such as `@typescript-eslint/no-explicit-any`.
- The file that `tsconfig` `extends` isn't analyzed.
- `exactOptionalPropertyTypes` has a large impact on existing code. Adopting it last is recommended.

## Versioning (SemVer)
- MAJOR: changes to the recommended tsconfig settings, incompatible changes to the output format
- MINOR: new rules
- PATCH: false-positive fixes

| Version | Date | Changes |
|---|---|---|
| 1.0.0 | 2026-10-13 | Initial release (implemented by inference from the summary of an article) |
