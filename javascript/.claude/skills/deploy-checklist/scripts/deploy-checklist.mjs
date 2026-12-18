/** deploy-checklist 補助スクリプト: リポジトリ構成と過去障害からデプロイ前チェックリストを作る。 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listFiles, readJsonIfExists, readText, runCli } from '../../_shared/cli.mjs';

const VERSION = '1.0.0';
const PHASES = { before: 'デプロイ前', during: 'デプロイ中', after: 'デプロイ後' };
const DEFAULT_INCIDENTS = fileURLToPath(new URL('../incidents.md', import.meta.url));

/** 構成の検出。キーは incidents.md のタグとしても使う。 */
const FACTS = {
  migration: ({ files }) => files.some((f) => /(^|\/)(migrations|drizzle)\/.+/.test(f)),
  container: ({ files }) => files.some((f) => /(^|\/)(Dockerfile|(docker-)?compose[^/]*\.ya?ml)$|^(k8s|helm)\//.test(f)),
  env: ({ files }) => files.some((f) => /(^|\/)\.env\.(example|sample)$/.test(f)),
  flag: ({ files }) => files.some((f) => /(^|\/)(feature[-_]?flags?|flags)[./]/i.test(f)),
  frontend: ({ deps }) => ['react', 'vue', 'svelte', 'solid-js', 'next', 'nuxt', 'astro', 'vite'].some((name) => name in deps),
  npm: ({ pkg }) => !!pkg && !pkg.private && !!(pkg.main || pkg.exports || pkg.bin),
  dependency: ({ pkg }) => !!pkg,
};

/** [必要な構成（null は常に）, 出典, フェーズ, 項目] */
const ITEMS = [
  [null, '共通', 'before', 'CI（テスト・Lint・型検査・ビルド）が対象コミットで成功している'],
  [null, '共通', 'before', 'リリース対象の差分とチケットが一致している（意図しない変更が混入していない）'],
  [null, '共通', 'before', 'ロールバック手順と判断基準（誰が・何を見て判断するか）が決まっている'],
  [null, '共通', 'before', 'デプロイ時間帯と関係者への周知が済んでいる'],
  [null, '共通', 'during', 'エラーレート・レイテンシのダッシュボードを監視している'],
  [null, '共通', 'after', '主要導線のスモークテストを実施した'],
  [null, '共通', 'after', 'エラーログに新規の例外が出ていない（目安: デプロイ後 15〜30 分）'],
  ['dependency', 'Node.js', 'before', 'ロックファイルがコミット済みで、`npm ci`（または --frozen-lockfile）で再現ビルドできる'],
  ['dependency', 'Node.js', 'before', '本番の Node.js の版が `engines` / `.nvmrc` と CI の版に一致している'],
  ['dependency', 'Node.js', 'before', '`npm audit --omit=dev` に未対応の high / critical がない'],
  ['dependency', 'Node.js', 'before', '実行時に必要なパッケージが devDependencies に入っていない'],
  ['frontend', 'フロントエンド', 'before', 'ビルド時に埋め込まれる公開用の環境変数が本番の値になっている（秘密情報を含まない）'],
  ['frontend', 'フロントエンド', 'before', 'ソースマップの公開範囲とバンドルサイズの増分を確認した'],
  ['frontend', 'フロントエンド', 'during', '旧バージョンを開いたままの利用者が、古いチャンクの読み込み失敗（ChunkLoadError）に陥らない'],
  ['frontend', 'フロントエンド', 'after', 'CDN / ブラウザキャッシュが更新され、新しいアセットが配信されている'],
  ['migration', 'DB マイグレーション', 'before', 'マイグレーションが旧バージョンのアプリと互換（expand → contract の順序）'],
  ['migration', 'DB マイグレーション', 'before', '大規模テーブルへの変更はロック方式と所要時間を本番相当データで確認済み'],
  ['migration', 'DB マイグレーション', 'before', 'ダウンマイグレーション、またはロールフォワード方針が決まっている'],
  ['migration', 'DB マイグレーション', 'before', '本番 DB のバックアップ / スナップショット取得を確認した'],
  ['container', 'コンテナ', 'before', 'デプロイするイメージのタグ / ダイジェストが CI 成果物と一致している'],
  ['container', 'コンテナ', 'before', 'リソース上限（`--max-old-space-size` を含む）とヘルスチェック設定を確認した'],
  ['container', 'コンテナ', 'during', 'SIGTERM で処理中のリクエストを終えてから停止し、新旧コンテナが混在しても問題ない'],
  ['env', '環境変数', 'before', '`.env.example` の新規キーが本番の設定（Secret 等）に登録済み（env-check で確認）'],
  ['flag', 'フィーチャーフラグ', 'before', '新規フラグの本番での初期値と、無効化する手順を確認した'],
  ['npm', 'npm パッケージ', 'before', '`npm pack --dry-run` で、公開物に不要なファイルや秘密情報が含まれていない'],
  ['npm', 'npm パッケージ', 'before', '`version` が変更内容に合う SemVer で、公開済みの版と重複していない'],
];

function incidentItems(file, tags) {
  if (!existsSync(file)) return [];
  return readText(file).split('\n').flatMap((line) => {
    const m = /^\s*[-*]\s*\[([\w-]+)\]\s*(.+)$/.exec(line);
    return m && tags.has(m[1]) ? [{ source: `過去の障害事例[${m[1]}]`, phase: 'before', text: `⚠ ${m[2].trim()}` }] : [];
  });
}

runCli(
  {
    description: 'リポジトリ構成と incidents.md からデプロイ前チェックリストを作る。',
    usage: 'deploy-checklist.mjs [--repo .] [--incidents <incidents.md>]',
    version: VERSION,
    options: { repo: { type: 'string', default: '.' }, incidents: { type: 'string', default: DEFAULT_INCIDENTS } },
  },
  ({ values: { repo, incidents } }) => {
    const pkg = readJsonIfExists(path.join(repo, 'package.json'));
    const facts = {
      pkg,
      deps: { ...pkg?.dependencies, ...pkg?.devDependencies },
      files: listFiles(repo).map((file) => path.relative(repo, file).replaceAll('\\', '/')),
    };
    const tags = new Set(['general', 'always', ...Object.keys(FACTS).filter((name) => FACTS[name](facts))]);
    const items = [
      ...ITEMS.filter(([requires]) => !requires || tags.has(requires)).map(([, source, phase, text]) => ({ source, phase, text })),
      ...incidentItems(incidents, tags),
    ];
    const sections = Object.entries(PHASES).map(([phase, title]) =>
      `## ${title}\n${items.filter((item) => item.phase === phase).map((item) => `- [ ] ${item.text} _（${item.source}）_`).join('\n')}`);
    console.log(['# デプロイ前チェックリスト', ...sections].join('\n\n'));
  },
);
