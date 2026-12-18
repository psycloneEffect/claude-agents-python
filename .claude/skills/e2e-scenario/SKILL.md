---
name: e2e-scenario
description: ユーザーストーリーと受け入れ条件から E2E テストシナリオ（Gherkin）を作成する。「E2E シナリオ作って」「/e2e-scenario」で使用。
metadata:
  version: "1.0.0"
---

# e2e-scenario

## 概要
ユーザーストーリー（「〜として、〜したい。なぜなら〜」/ "As a ..., I want ..., so that ..."）と受け入れ条件から、正常系・異常系の E2E シナリオを Gherkin 形式で生成する。構造化と網羅はスクリプト、具体的な画面操作・テストデータは Claude が補う。

## 使うタイミング
- 新機能の受け入れテスト設計、Playwright / Cypress 実装前のシナリオ整理
- `/e2e-scenario <ストーリーファイル or 本文>`

## 手順
1. ストーリーを以下の形式のテキストに整える（不足があればユーザーに確認）。
   ```text
   ログイン済みユーザーとして、注文履歴を CSV で出力したい。なぜなら経費精算に使うため。
   - 期間を指定して出力できる
   - 該当データがない場合はメッセージを表示する
   ```
2. 下記スクリプトを `scripts/e2e_scenario.py` として実行し、`.feature` の骨組みを得る。
3. Claude が各 Step を具体化する（URL、操作対象の要素、テストデータ、期待表示）。
4. 必要に応じて Playwright 等の実装コードに変換する（別途ユーザーに確認）。

## 設計（OOP）
```mermaid
classDiagram
    class UserStory {+role +goal +benefit +criteria +parse(text)$}
    class Scenario {+title +kind +given +when +then}
    class ScenarioStrategy {<<abstract>> +build(story, criterion) list~Scenario~}
    ScenarioStrategy <|-- HappyPathStrategy
    ScenarioStrategy <|-- NegativePathStrategy
    ScenarioBuilder o-- ScenarioStrategy
    ScenarioBuilder --> UserStory
    class ScenarioRenderer {<<abstract>> +render(story, scenarios)}
    ScenarioRenderer <|-- GherkinRenderer
```
- `UserStory.parse()` は**ファクトリメソッド**。日本語・英語の書式をそれぞれ正規表現で解釈する。
- 正常系/異常系の生成を **Strategy** に分け、境界値など新しい観点を追加しやすくする。

## 実装（補助スクリプト: scripts/e2e_scenario.py）
```python
#!/usr/bin/env python3
"""e2e-scenario 補助スクリプト: ユーザーストーリーから Gherkin シナリオの骨組みを生成する。"""

from __future__ import annotations

import argparse
import re
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from enum import Enum
from pathlib import Path

__version__ = "1.0.0"


@dataclass(frozen=True)
class UserStory:
    role: str
    goal: str
    benefit: str
    criteria: tuple[str, ...]

    _JA = re.compile(
        r"(?P<role>.+?)として[、,]\s*(?P<goal>.+?)(?:たい)[。.]?\s*(?:なぜなら|それは)?(?P<benefit>.*)"
    )
    _EN = re.compile(
        r"As an? (?P<role>.+?), I want (?:to )?(?P<goal>.+?)(?:,? so that (?P<benefit>.+))?$",
        re.IGNORECASE,
    )

    @classmethod
    def parse(cls, text: str) -> UserStory:
        lines = [l.strip() for l in text.strip().splitlines() if l.strip()]
        if not lines:
            raise ValueError("ストーリーが空です")
        criteria = tuple(re.sub(r"^[-*・]\s*|^\d+[.)]\s*", "", l) for l in lines[1:])
        for regex in (cls._EN, cls._JA):
            m = regex.match(lines[0])
            if m:
                return cls(
                    m["role"].strip(),
                    m["goal"].strip(),
                    (m["benefit"] or "").strip(" 。."),
                    criteria,
                )
        raise ValueError(
            "ストーリー形式を解釈できません: 「〜として、〜したい。」または 'As a ..., I want ...'"
        )


class Kind(Enum):
    HAPPY = "正常系"
    NEGATIVE = "異常系"


@dataclass
class Scenario:
    title: str
    kind: Kind
    given: list[str] = field(default_factory=list)
    when: list[str] = field(default_factory=list)
    then: list[str] = field(default_factory=list)


class ScenarioStrategy(ABC):
    @abstractmethod
    def build(self, story: UserStory, criterion: str) -> list[Scenario]: ...


class HappyPathStrategy(ScenarioStrategy):
    def build(self, story: UserStory, criterion: str) -> list[Scenario]:
        return [
            Scenario(
                criterion,
                Kind.HAPPY,
                given=[f"{story.role}でログインしている", "TODO: 前提データ"],
                when=[f"TODO: 「{criterion}」を満たす操作"],
                then=[f"{criterion}", "TODO: 画面上の具体的な期待表示"],
            )
        ]


class NegativePathStrategy(ScenarioStrategy):
    _NEGATIVE_HINTS = ("ない場合", "エラー", "失敗", "不正", "invalid", "error", "fail", "without")

    def build(self, story: UserStory, criterion: str) -> list[Scenario]:
        if any(h in criterion.lower() for h in self._NEGATIVE_HINTS):
            return []  # 受け入れ条件自体が異常系なら HappyPath 側で網羅済み
        return [
            Scenario(
                f"{criterion}（入力不正・権限なし）",
                Kind.NEGATIVE,
                given=["TODO: 権限のないユーザー、または不正な入力値"],
                when=[f"TODO: 「{criterion}」の操作を試みる"],
                then=["エラーメッセージが表示される", "データは変更されない"],
            )
        ]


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
        want = story.goal + (
            "たい" if re.search(r"[ぁ-ん]$", story.goal) else ""
        )  # 日本語の動詞連用形なら「たい」を補う
        out = [
            "# language: ja",
            f"機能: {want}",
            f"  {story.role}として、{want}",
            f"  なぜなら{story.benefit}" if story.benefit else "",
        ]
        for sc in scenarios:
            out += [
                "",
                f"  @{'happy' if sc.kind is Kind.HAPPY else 'negative'}",
                f"  シナリオ: {sc.title}",
            ]
            for keyword, steps in (("前提", sc.given), ("もし", sc.when), ("ならば", sc.then)):
                for i, step in enumerate(steps):
                    out.append(f"    {keyword if i == 0 else 'かつ'} {step}")
        return "\n".join(line for line in out if line is not None) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "story", type=Path, help="ストーリーを書いたテキストファイル（- で標準入力）"
    )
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

## 出力フォーマット
- `features/<機能名>.feature`（Gherkin 日本語キーワード）
- 末尾に Markdown で「シナリオ一覧（正常系 n / 異常系 n）」と「未確定事項」

## 制約・注意
- 日本語ストーリーの解析は「〜として、〜したい」の定型に依存。崩れた文章は Claude が整形してから渡す。
- 生成される Step は `TODO` を含む。実装前に具体化が必要。

## バージョン管理（SemVer）
- MAJOR: 入力書式・出力 Gherkin 構造の非互換変更
- MINOR: Strategy・Renderer（Playwright 出力等）の追加
- PATCH: パース不具合の修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-10-13 | 初版（記事の概要から推測して実装） |
