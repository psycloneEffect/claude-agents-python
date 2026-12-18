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
1. Changesets / semantic-release / release-please を使っているか確認する（`.changeset/`、`.releaserc*`、`release-please-config.json`）。使っていればその流儀に従い、本スキルは文章の推敲だけに使う。
2. 補助スクリプトを実行する。`--from` 省略時は最新タグ、タグがなければ `package.json` の `version` を基準にする。
   ```bash
   node .claude/skills/changelog-writer/scripts/changelog-writer.mjs
   ```
3. 出力の「次バージョン案」を確認する。`BREAKING CHANGE` / `!` があれば MAJOR（0.x 系では MINOR）。
4. 各項目を **利用者視点の文章** に書き換える（内部リファクタリングなど利用者に無関係な項目は除外を提案）。Node.js の対応版の引き上げ、`exports` の変更、型の変更は破壊的変更になりうる。
5. 規約外のコミット（「Unclassified」）は内容を読んで適切なセクションに振り分ける。
6. 既存 `CHANGELOG.md` の `## [Unreleased]` 直下に挿入し、差分を提示する。`npm version`・タグ作成・`npm publish` は行わない（ユーザーが実施）。

## 出力フォーマット
Keep a Changelog 準拠:
```markdown
## [1.3.0] - 2026-12-18
### Added
- **auth**: SSO ログインに対応 (a1b2c3d)
### Fixed
- ...
```

## 制約・注意
- Conventional Commits に従っていないリポジトリでは「Unclassified」が多くなる。
- 次バージョンは**提案**。最終決定とタグ付けはユーザーが行う。
- プレリリース（`-rc.1` 等）の採番には対応しない。モノレポの `pkg@1.2.3` 形式のタグは `--from` で明示する。

## バージョン管理（SemVer）
- MAJOR: 出力形式（Keep a Changelog 以外への変更）や CLI の非互換変更
- MINOR: プレリリース対応などの機能追加
- PATCH: パース不具合の修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-12-18 | 初版（claude-agents-python の changelog-writer 1.0.0 を移植。package.json の版を基準にできるようにした） |
