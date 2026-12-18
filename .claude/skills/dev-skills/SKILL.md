---
name: dev-skills
description: 開発用 20 スキルの親（ハブ）。依頼内容から適切なスキルを選び、レビュー・リリースなどの連携フローで順に呼び出す。「どのスキルを使う？」「PR 出す前に一通りチェック」「リリース準備」「/dev-skills」で使用。
metadata:
  version: "1.0.0"
---

# dev-skills

## 概要
`.claude/skills/` 配下の 20 スキル（コードレビュー系・テスト系・ドキュメント系・リファクタリング系・デプロイ運用系・コミュニケーション管理系）の親スキル。役割は次の 3 つで、個々の処理は各子スキルに委譲する。

1. **ルーティング**: 依頼に合う子スキルを選ぶ
2. **ワークフロー**: 複数スキルを決まった順序で連携させる
3. **ガバナンス**: 共通ルール（`code-review/checklist.md`）とバージョン管理（SemVer）の一元管理

## 使うタイミング
- どのスキルを使えばよいか分からない依頼
- 「PR 前に一通り」「リリース準備して」など、複数スキルにまたがる依頼
- スキル群の一覧・バージョン確認（`/dev-skills list`）

## スキルカタログ
| カテゴリ | スキル | 用途 | 主な入力 |
|---|---|---|---|
| コードレビュー | `code-review` | 可読性・セキュリティ・パフォーマンスの統一レビュー | パス / 差分 |
| | `security-check` | OWASP Top 10 観点のリスク洗い出し | パス |
| | `perf-review` | N+1・多重ループ・非効率クエリの指摘 | パス |
| | `naming-review` | 命名規則の統一チェック | パス |
| テスト | `test-gen` | ユニットテストの骨組み生成 | ファイル |
| | `e2e-scenario` | ユーザーストーリーから Gherkin シナリオ | ストーリー |
| | `edge-case-finder` | 境界値・異常系の列挙 | ファイル・関数 |
| ドキュメント | `doc-gen` | docstring / JSDoc / TSDoc 生成 | パス |
| | `readme-update` | 差分に応じた README 更新 | base ブランチ |
| | `changelog-writer` | CHANGELOG と次バージョン案 | タグ範囲 |
| | `api-doc` | OpenAPI ドラフト生成 | パス |
| リファクタリング | `refactor` | 重複排除・関数分割・責務整理 | パス |
| | `type-strengthen` | TypeScript の型強化 | パス / tsconfig |
| | `sql-optimize` | スロークエリ改善・インデックス設計 | .sql / ログ |
| デプロイ・運用 | `deploy-checklist` | 本番デプロイ前チェックリスト | リポジトリ |
| | `rollback-guide` | ロールバック手順書 | 戻し先バージョン |
| | `env-check` | 環境変数の漏れ・差分検出 | .env 群 |
| コミュニケーション・管理 | `commit-msg` | Conventional Commits メッセージ | ステージ済み差分 |
| | `pr-description` | PR テンプレートに沿った説明文 | base ブランチ |
| | `task-breakdown` | タスク分解と Issue 化 | 要件 |

各スキルのバージョンは `scripts/skill_registry.py` の出力で確認する（本表には書かない。二重管理を避けるため）。

## ルーティング規則
1. ユーザーがスキル名（`/xxx`）を指定した場合は、それを使う。本スキルは介入しない。
2. 依頼が 1 つの目的なら、カタログの「用途」で最も近い子スキルを 1 つ選び、その SKILL.md の手順に従う。
3. 依頼が複数の目的を含む、または下記ワークフローの名前・意図に一致する場合は、ワークフローを実行する。
4. 該当する子スキルがない場合は、無理に当てはめず通常どおり対応する。新スキル化の候補なら最後に一言提案する。

選んだスキルは、実行前に 1 行で宣言する（例:「`security-check` で確認します」）。

## ワークフロー
各ステップは子スキルの SKILL.md の手順に従って実行する。前のステップで **High の指摘や検証エラーが出たら、次へ進まずにユーザーへ報告して判断を仰ぐ。**

### A. PR 前チェック（「PR 出す前に一通り」）
1. `code-review`（`checklist.md` を適用）
2. `security-check` ※外部入力・認証・SQL に触れる変更がある場合
3. `perf-review` ※ループ・DB アクセスに触れる変更がある場合
4. `test-gen` / `edge-case-finder` ※テストが追加されていない場合
5. `readme-update` / `doc-gen` ※公開 I/F・設定・依存が変わった場合
6. `commit-msg` → `pr-description`

### B. リリース準備（「リリース準備して」）
1. `changelog-writer`（次バージョン案を確定させる。最終決定はユーザー）
2. `env-check`
3. `deploy-checklist`（`env-check` の結果を反映）
4. `rollback-guide`（戻し先 = 現行の本番バージョン）

### C. 新機能の着手（「この機能を作りたい」）
1. `task-breakdown`
2. `e2e-scenario`（受け入れ条件からシナリオ化）
3. `api-doc` ※API を追加・変更する場合

### D. 品質改善（「技術的負債を減らしたい」）
1. `refactor`（先に特性テストの有無を確認）
2. `type-strengthen` ※TypeScript
3. `sql-optimize` ※スロークエリがある場合
4. `naming-review`

条件付きステップ（※）を飛ばした場合は、飛ばした理由を最終報告に 1 行で書く。

## 共通ルール（全子スキルに適用）
- チーム規約は `code-review/checklist.md` が正。子スキルの指示と矛盾する場合は checklist.md を優先する。
- 補助スクリプトの結果はヒューリスティック。そのまま結論にせず、Claude がコードを読んで確認する。
- 外部への書き込み（コミット、PR / Issue 作成、デプロイ、本番 DB 操作）は実行しない。コマンドや本文を提示し、実行はユーザーが行う。
- 秘密情報（`.env` の値、トークン）は会話やレポートに出さない。

## ワークフロー実行時の最終報告
```markdown
## <ワークフロー名> 結果
| ステップ | スキル | 結果 | 要対応 |
|---|---|---|---|
| 1 | code-review | High 0 / Medium 2 | 2 件 |
### 要対応の指摘（重大度順）
### スキップしたステップと理由
### 次のアクション
```

## 設計（OOP）: スキルレジストリ
スキル群の整合性（名前・バージョン・スクリプトとの同期）を検査し、カタログを生成する補助スクリプト。
```mermaid
classDiagram
    class SemVer {+major +minor +patch +parse(s)$}
    class SkillManifest {+name +description +version +directory +script_versions +load(dir)$}
    class SkillRegistry {+manifests +discover(root)$ +get(name)}
    class ManifestRule {<<abstract>> +check(SkillManifest) list~str~}
    ManifestRule <|-- NameRule
    ManifestRule <|-- DescriptionRule
    ManifestRule <|-- SemVerRule
    ManifestRule <|-- ScriptVersionSyncRule
    RegistryAuditor o-- ManifestRule
    RegistryAuditor --> SkillRegistry
    SkillRegistry o-- SkillManifest
    SkillManifest --> SemVer
```
- `SkillManifest` は SKILL.md の frontmatter と `scripts/*.py` の `__version__` を読み込む値オブジェクト。
- 検査ルールは **Strategy** として追加可能（例: 「checklist.md の参照有無」ルールを足す）。

## 実装（補助スクリプト: scripts/skill_registry.py）
```python
#!/usr/bin/env python3
"""dev-skills 補助スクリプト: スキル群の一覧表示と整合性チェック（名前・SemVer・スクリプト版数の同期）。"""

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
            raise ValueError(f"SemVer（MAJOR.MINOR.PATCH）ではありません: {text!r}")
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
    """name はディレクトリ名と一致し、小文字・数字・ハイフンのみ（64 文字以内）。"""

    _RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")

    def check(self, m: SkillManifest) -> list[str]:
        errors = []
        if m.name != m.directory.name:
            errors.append(f"name `{m.name}` がディレクトリ名 `{m.directory.name}` と不一致")
        if not self._RE.match(m.name) or len(m.name) > 64:
            errors.append(f"name `{m.name}` は小文字英数字とハイフン、64 文字以内にする")
        return errors


class DescriptionRule(ManifestRule):
    def __init__(self, max_len: int = 1024) -> None:
        self.max_len = max_len

    def check(self, m: SkillManifest) -> list[str]:
        if not m.description:
            return ["description がない（自動選択されなくなる）"]
        return (
            [f"description が {len(m.description)} 文字（上限 {self.max_len}）"]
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
    """補助スクリプトの __version__ は SKILL.md の version と一致させる（片方だけ上げる事故を防ぐ）。"""

    def check(self, m: SkillManifest) -> list[str]:
        return [
            f"scripts/{name} の __version__ {v or '(なし)'} が SKILL.md の {m.version} と不一致"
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
        help="skills ディレクトリ（既定: このスクリプトの 2 階層上）",
    )
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    registry = SkillRegistry.discover(args.root)
    if args.command == "list":
        print("| スキル | バージョン | スクリプト |\n|---|---|---|")
        for m in registry.manifests:
            print(f"| `{m.name}` | {m.version} | {', '.join(m.script_versions) or '-'} |")
        print(
            f"\n合計 {len(registry.manifests)} スキル（子 {len(registry.children())}）",
            file=sys.stderr,
        )
        return 0
    problems = RegistryAuditor(
        [NameRule(), DescriptionRule(), SemVerRule(), ScriptVersionSyncRule()]
    ).audit(registry)
    if not problems:
        print(f"OK: {len(registry.manifests)} スキルすべて整合しています。")
        return 0
    for name, errors in problems.items():
        print(f"## {name}\n" + "\n".join(f"- {e}" for e in errors))
    return 1


if __name__ == "__main__":
    sys.exit(main())
```

## バージョン管理（SemVer）
**スキル単位で独立して版数を管理する。** 各スキルの `metadata.version` と、補助スクリプトの `__version__` は常に一致させる（`audit` で検査）。

| 変更内容 | 上げる桁 |
|---|---|
| 出力フォーマット・CLI 引数・終了コード・入力書式の非互換変更 | MAJOR |
| ルール・対応言語・機能の後方互換な追加 | MINOR |
| 誤検知修正・文言修正・ドキュメントの明確化 | PATCH |

本スキル（dev-skills）自体の版数:
- MAJOR: ワークフローの手順・停止条件の非互換変更、子スキルの削除・改名
- MINOR: 子スキルやワークフローの追加
- PATCH: 文言・カタログ説明の修正

変更時は対象スキルの「バージョン履歴」表に 1 行追記し、`python3 .claude/skills/dev-skills/scripts/skill_registry.py audit` が通ることを確認する。

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-10-13 | 初版（20 スキルのハブ、4 ワークフロー、レジストリ監査） |
