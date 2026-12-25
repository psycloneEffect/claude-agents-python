---
name: e2e-scenario
description: Writes E2E test scenarios (Gherkin) from a user story and its acceptance criteria. Use for "write E2E scenarios" or "/e2e-scenario".
metadata:
  version: "1.1.0"
---

# e2e-scenario

## Overview
Generates happy-path and error E2E scenarios in Gherkin from a user story ("As a ..., I want ..., so that ..." or 「〜として、〜したい。なぜなら〜」) and its acceptance criteria. The script handles structure and coverage; Claude fills in the concrete UI actions and test data.

## When to use
- Designing acceptance tests for a new feature, organizing scenarios before implementing them in Playwright / Cypress
- `/e2e-scenario <story file or text>`

## Steps
1. Put the story into text in the following form (ask the user if anything is missing).
   ```text
   As a logged-in user, I want to export my order history as CSV, so that I can use it for expense reports.
   - I can export orders for a chosen date range
   - A message is shown when there is no matching data
   ```
   Japanese stories work too:
   ```text
   ログイン済みユーザーとして、注文履歴を CSV で出力したい。なぜなら経費精算に使うため。
   - 期間を指定して出力できる
   - 該当データがない場合はメッセージを表示する
   ```
2. Run the script below as `scripts/e2e_scenario.py` to get a `.feature` skeleton.
3. Claude makes each step concrete (URLs, elements to interact with, test data, expected display).
4. If needed, convert it to an implementation such as Playwright (confirm with the user separately).

## Design (OOP)
```mermaid
classDiagram
    class UserStory {+role +goal +benefit +criteria +parse(text)$}
    class Language {<<abstract>> +happy(role, criterion) +negative(criterion) +header(story)}
    Language <|-- English
    Language <|-- Japanese
    UserStory --> Language
    class Scenario {+title +kind +given +when +then}
    class ScenarioStrategy {<<abstract>> +build(story, criterion) list~Scenario~}
    ScenarioStrategy <|-- HappyPathStrategy
    ScenarioStrategy <|-- NegativePathStrategy
    ScenarioBuilder o-- ScenarioStrategy
    ScenarioBuilder --> UserStory
    class ScenarioRenderer {<<abstract>> +render(story, scenarios)}
    ScenarioRenderer <|-- GherkinRenderer
```
- `UserStory.parse()` is a **factory method**. The language of the story selects a `Language`, which holds the story format and all output text.
- Happy-path and error generation are separate **Strategies**, so new angles such as boundary values are easy to add.

## Implementation (helper script: scripts/e2e_scenario.py)
```python
#!/usr/bin/env python3
"""e2e-scenario helper script: generates a Gherkin scenario skeleton from a user story."""

from __future__ import annotations

import argparse
import re
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from enum import Enum
from pathlib import Path

__version__ = "1.1.0"


@dataclass(frozen=True)
class Steps:
    title: str
    given: tuple[str, ...]
    when: tuple[str, ...]
    then: tuple[str, ...]


class Language(ABC):
    """A story language. The output is written in the language of the story."""

    story_format: re.Pattern[str]
    # If an acceptance criterion is itself an error case, no separate error scenario is derived
    negative_hint: re.Pattern[str]
    scenario: str
    given: str
    when: str
    then: str
    and_: str

    def role(self, match: re.Match[str]) -> str:
        return match["role"].strip()

    def goal(self, match: re.Match[str]) -> str:
        return match["goal"].strip()

    @abstractmethod
    def happy(self, role: str, criterion: str) -> Steps: ...

    @abstractmethod
    def negative(self, criterion: str) -> Steps: ...

    @abstractmethod
    def header(self, story: UserStory) -> list[str]: ...


class English(Language):
    story_format = re.compile(
        r"As (?P<article>an?|the) (?P<role>.+?), I want (?P<goal>.+?)"
        r"(?:,? so that (?P<benefit>.+?))?\.?$",
        re.IGNORECASE,
    )
    negative_hint = re.compile(
        r"\b(?:invalid|error|fail(?:s|ed|ure)?|without|cannot|can't|unauthori[sz]ed|forbidden"
        r"|no (?:matching|data|results?))\b",
        re.IGNORECASE,
    )
    scenario, given, when, then, and_ = "Scenario", "Given", "When", "Then", "And"

    def role(self, match: re.Match[str]) -> str:
        return f"{match['article'].lower()} {match['role'].strip()}"

    def happy(self, role: str, criterion: str) -> Steps:
        return Steps(
            criterion,
            (f"I am signed in as {role}", "TODO: preconditions and test data"),
            (f'TODO: the action that satisfies "{criterion}"',),
            (criterion, "TODO: the exact result shown on screen"),
        )

    def negative(self, criterion: str) -> Steps:
        return Steps(
            f"{criterion} (invalid input or no permission)",
            ("TODO: a user without permission, or invalid input",),
            (f'TODO: attempt the action for "{criterion}"',),
            ("an error message is shown", "no data is changed"),
        )

    def header(self, story: UserStory) -> list[str]:
        title = re.sub(r"^to ", "", story.goal, flags=re.IGNORECASE)
        return [
            f"Feature: {title[:1].upper()}{title[1:]}",
            f"  As {story.role}, I want {story.goal}",
            f"  so that {story.benefit}" if story.benefit else "",
        ]


class Japanese(Language):
    story_format = re.compile(
        r"(?P<role>.+?)として[、,]\s*(?P<goal>.+?)(?:たい)[。.]?\s*(?:なぜなら|それは)?(?P<benefit>.*)"
    )
    negative_hint = re.compile(r"ない場合|エラー|失敗|不正|invalid|error|fail|without", re.IGNORECASE)
    scenario, given, when, then, and_ = "シナリオ", "前提", "もし", "ならば", "かつ"

    def happy(self, role: str, criterion: str) -> Steps:
        return Steps(
            criterion,
            (f"{role}でログインしている", "TODO: 前提データ"),
            (f"TODO: 「{criterion}」を満たす操作",),
            (criterion, "TODO: 画面上の具体的な期待表示"),
        )

    def negative(self, criterion: str) -> Steps:
        return Steps(
            f"{criterion}（入力不正・権限なし）",
            ("TODO: 権限のないユーザー、または不正な入力値",),
            (f"TODO: 「{criterion}」の操作を試みる",),
            ("エラーメッセージが表示される", "データは変更されない"),
        )

    def header(self, story: UserStory) -> list[str]:
        # The format cuts the goal off at the verb stem, so put the "たい" ending back
        want = story.goal + ("たい" if re.search(r"[ぁ-ん]$", story.goal) else "")
        return [
            "# language: ja",
            f"機能: {want}",
            f"  {story.role}として、{want}",
            f"  なぜなら{story.benefit}" if story.benefit else "",
        ]


LANGUAGES: tuple[Language, ...] = (English(), Japanese())


@dataclass(frozen=True)
class UserStory:
    role: str
    goal: str
    benefit: str
    criteria: tuple[str, ...]
    language: Language

    @classmethod
    def parse(cls, text: str) -> UserStory:
        lines = [l.strip() for l in text.strip().splitlines() if l.strip()]
        if not lines:
            raise ValueError("The story is empty")
        criteria = tuple(re.sub(r"^[-*・]\s*|^\d+[.)]\s*", "", l) for l in lines[1:])
        for language in LANGUAGES:
            m = language.story_format.match(lines[0])
            if m:
                benefit = (m["benefit"] or "").strip(" 。.")
                return cls(language.role(m), language.goal(m), benefit, criteria, language)
        raise ValueError(
            "Can't parse the story. Use the form 'As a ..., I want ..., so that ...' "
            "or 「〜として、〜したい。なぜなら〜」"
        )


class Kind(Enum):
    HAPPY = "happy"
    NEGATIVE = "negative"


@dataclass
class Scenario:
    title: str
    kind: Kind
    given: list[str] = field(default_factory=list)
    when: list[str] = field(default_factory=list)
    then: list[str] = field(default_factory=list)

    @classmethod
    def of(cls, kind: Kind, steps: Steps) -> Scenario:
        return cls(steps.title, kind, list(steps.given), list(steps.when), list(steps.then))


class ScenarioStrategy(ABC):
    @abstractmethod
    def build(self, story: UserStory, criterion: str) -> list[Scenario]: ...


class HappyPathStrategy(ScenarioStrategy):
    def build(self, story: UserStory, criterion: str) -> list[Scenario]:
        return [Scenario.of(Kind.HAPPY, story.language.happy(story.role, criterion))]


class NegativePathStrategy(ScenarioStrategy):
    def build(self, story: UserStory, criterion: str) -> list[Scenario]:
        if story.language.negative_hint.search(criterion):
            return []  # The criterion is itself an error case, so HappyPathStrategy covers it
        return [Scenario.of(Kind.NEGATIVE, story.language.negative(criterion))]


class ScenarioBuilder:
    def __init__(self, strategies: list[ScenarioStrategy]) -> None:
        self.strategies = strategies

    def build(self, story: UserStory) -> list[Scenario]:
        criteria = story.criteria or (story.goal,)
        return [s for c in criteria for st in self.strategies for s in st.build(story, c)]


class ScenarioRenderer(ABC):
    @abstractmethod
    def render(self, story: UserStory, scenarios: list[Scenario]) -> str: ...


class GherkinRenderer(ScenarioRenderer):
    def render(self, story: UserStory, scenarios: list[Scenario]) -> str:
        lang = story.language
        out = lang.header(story)
        for sc in scenarios:
            out += ["", f"  @{sc.kind.value}", f"  {lang.scenario}: {sc.title}"]
            for keyword, steps in ((lang.given, sc.given), (lang.when, sc.when), (lang.then, sc.then)):
                for i, step in enumerate(steps):
                    out.append(f"    {keyword if i == 0 else lang.and_} {step}")
        return "\n".join(out) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("story", type=Path, help="text file with the story (- for standard input)")
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    text = sys.stdin.read() if str(args.story) == "-" else args.story.read_text(encoding="utf-8")
    story = UserStory.parse(text)
    scenarios = ScenarioBuilder([HappyPathStrategy(), NegativePathStrategy()]).build(story)
    print(GherkinRenderer().render(story, scenarios))
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

## Output format
- `features/<feature>.feature` (Gherkin), in the language of the story. Japanese stories get Japanese keywords (`# language: ja`)
- Followed by, in Markdown, a "Scenario list (happy path n / error n)" and "Open questions"

## Constraints and notes
- Parsing relies on the "As a ..., I want ..." or 「〜として、〜したい」 pattern. Claude reshapes free-form text into it before passing it in.
- Generated steps contain `TODO` and need to be made concrete before implementation.

## Versioning (SemVer)
- MAJOR: incompatible changes to the input format or the Gherkin output structure
- MINOR: new strategies, renderers (Playwright output, etc.) or story languages
- PATCH: parsing fixes

| Version | Date | Changes |
|---|---|---|
| 1.1.0 | 2026-12-25 | Write an English skeleton for English stories (it used to mix Japanese and English) |
| 1.0.0 | 2026-10-13 | Initial release (implemented by inference from the summary of an article) |
