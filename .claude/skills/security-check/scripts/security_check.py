#!/usr/bin/env python3
"""security-check helper script: detects dangerous patterns from the OWASP Top 10 perspective."""

from __future__ import annotations

import argparse
import re
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path

__version__ = "1.0.0"
EXCLUDE_DIRS = {".git", ".venv", "venv", "node_modules", "vendor", "dist", "build"}
ALL = frozenset({".py", ".js", ".ts", ".tsx", ".jsx", ".php", ".rb", ".go"})


@dataclass(frozen=True)
class Finding:
    rule_id: str
    owasp: str
    severity: str
    path: Path
    line: int
    message: str


class Rule(ABC):
    rule_id: str
    owasp: str
    severity: str
    extensions: frozenset[str]

    def applies_to(self, path: Path) -> bool:
        return path.suffix in self.extensions

    @abstractmethod
    def check(self, path: Path, text: str) -> list[Finding]: ...


@dataclass
class PatternRule(Rule):
    rule_id: str
    owasp: str
    severity: str
    pattern: str
    message: str
    extensions: frozenset[str] = ALL
    _regex: re.Pattern[str] = field(init=False, repr=False)

    def __post_init__(self) -> None:
        self._regex = re.compile(self.pattern, re.IGNORECASE)

    def check(self, path: Path, text: str) -> list[Finding]:
        return [
            Finding(self.rule_id, self.owasp, self.severity, path, no, self.message)
            for no, line in enumerate(text.splitlines(), 1)
            if self._regex.search(line)
        ]


DEFAULT_RULES: list[Rule] = [
    PatternRule(
        "SC001",
        "A03 Injection",
        "High",
        r"""(execute|query|raw)\s*\(\s*(f["']|["'][^"']*["']\s*(\+|%)|`[^`]*\$\{)""",
        "SQL is built by string concatenation / interpolation. Use placeholders",
    ),
    PatternRule(
        "SC002",
        "A03 Injection",
        "High",
        r"\b(eval|exec)\s*\(",
        "Use of eval/exec. Arbitrary code execution if external input reaches it",
    ),
    PatternRule(
        "SC003",
        "A03 Injection",
        "High",
        r"shell\s*=\s*True|child_process\.exec\(",
        "Command run through a shell. Switch to an argument list",
    ),
    PatternRule(
        "SC004",
        "A02 Cryptographic Failures",
        "Medium",
        r"\b(md5|sha1)\s*\(|createHash\(['\"](md5|sha1)",
        "Weak hash. Use bcrypt/argon2 for passwords, and SHA-256 or stronger for tamper detection",
    ),
    PatternRule(
        "SC005",
        "A07 Identification and Authentication Failures",
        "High",
        r"""(password|secret|api_?key|token)\s*[:=]\s*["'][^"']{6,}["']""",
        "Hard-coded credentials",
    ),
    PatternRule(
        "SC006",
        "A07 Identification and Authentication Failures",
        "Medium",
        r"verify\s*=\s*False|rejectUnauthorized\s*:\s*false|InsecureSkipVerify\s*:\s*true",
        "TLS certificate verification is disabled",
    ),
    PatternRule(
        "SC007",
        "A08 Software and Data Integrity Failures",
        "High",
        r"pickle\.loads?\(|yaml\.load\((?!.*SafeLoader)|unserialize\(",
        "Deserialization of untrusted data",
    ),
    PatternRule(
        "SC008",
        "A05 Security Misconfiguration",
        "Medium",
        r"DEBUG\s*=\s*True|debug\s*=\s*True|Access-Control-Allow-Origin['\"]?\s*[,:]\s*['\"]\*",
        "Debugging enabled, or wildcard CORS",
    ),
    PatternRule(
        "SC009",
        "A03 Injection (XSS)",
        "Medium",
        r"innerHTML\s*=|dangerouslySetInnerHTML|\|\s*safe\b",
        "Possible XSS through bypassed escaping",
    ),
    PatternRule(
        "SC010",
        "A10 SSRF",
        "Medium",
        r"(requests\.(get|post)|fetch|axios\.(get|post))\(\s*(request|req)\.",
        "The server may be accessing a URL taken from the request",
    ),
]


class RuleSet:
    def __init__(self, rules: list[Rule]) -> None:
        self._rules = rules

    def for_file(self, path: Path) -> list[Rule]:
        return [r for r in self._rules if r.applies_to(path)]


class SecurityScanner:
    def __init__(self, rule_set: RuleSet) -> None:
        self.rule_set = rule_set

    def scan(self, root: Path) -> list[Finding]:
        files = (
            [root]
            if root.is_file()
            else [
                p
                for p in root.rglob("*")
                if p.is_file() and p.suffix in ALL and not EXCLUDE_DIRS & set(p.parts)
            ]
        )
        findings: list[Finding] = []
        for path in sorted(files):
            try:
                text = path.read_text(encoding="utf-8")
            except UnicodeDecodeError:
                continue
            for rule in self.rule_set.for_file(path):
                findings.extend(rule.check(path, text))
        return findings


class OwaspReporter:
    _ORDER = {"High": 0, "Medium": 1, "Low": 2}

    def render(self, findings: list[Finding]) -> str:
        if not findings:
            return "No findings from pattern detection (design-level risks need a separate check)."
        rows = ["| Severity | OWASP | Location | Rule | Details |", "|---|---|---|---|---|"]
        for f in sorted(findings, key=lambda f: (self._ORDER[f.severity], str(f.path), f.line)):
            rows.append(
                f"| {f.severity} | {f.owasp} | {f.path}:{f.line} | {f.rule_id} | {f.message} |"
            )
        return "\n".join(rows)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path, nargs="?", default=Path("."))
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    findings = SecurityScanner(RuleSet(DEFAULT_RULES)).scan(args.target)
    print(OwaspReporter().render(findings))
    return 1 if any(f.severity == "High" for f in findings) else 0


if __name__ == "__main__":
    sys.exit(main())
