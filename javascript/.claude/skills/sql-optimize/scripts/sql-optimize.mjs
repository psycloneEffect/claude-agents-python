/** sql-optimize 補助スクリプト: SQL ファイルや JS/TS 内の SQL からアンチパターンとインデックス候補を出す。 */
import path from 'node:path';
import { JS_EXTENSIONS, collectFiles, displayPath, oneOf, readText, runCli, table } from '../../_shared/cli.mjs';
import { JsSource } from '../../_shared/js-source.mjs';

const VERSION = '1.0.0';
const CLAUSE_END = String.raw`(?=\bGROUP\s+BY\b|\bORDER\s+BY\b|\bLIMIT\b|\bHAVING\b|\bUNION\b|\bOFFSET\b|\bRETURNING\b|$)`;
const COLUMN = String.raw`(?:\w+\.)?(\w+)`;
const KEYWORDS = new Set(['NOT', 'AND', 'OR', 'WHERE', 'IS', 'NULL', 'EXISTS', 'SELECT', 'BETWEEN', 'LIKE']);

const unique = (names) => [...new Set(names)].filter((name) => !KEYWORDS.has(name.toUpperCase()));
const columnsBefore = (operators, where) =>
  unique([...where.matchAll(new RegExp(`${COLUMN}\\s*(?:${operators})`, 'gi'))].map((m) => m[1]));

/** 1 つの SQL 文から、検査に必要な句を取り出す。 */
function parseStatement(text, where) {
  const sql = text.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim();
  const whereClause = new RegExp(`\\bWHERE\\b(.*?)${CLAUSE_END}`, 'i').exec(sql)?.[1] ?? '';
  const equality = columnsBefore(String.raw`=|\bIN\b`, whereClause);
  const range = columnsBefore(String.raw`<=|>=|<|>|\bBETWEEN\b|\bLIKE\s+'[^%]`, whereClause).filter((c) => !equality.includes(c));
  const orderBy = /\bORDER\s+BY\s+(.*?)(?=\bLIMIT\b|\bOFFSET\b|$)/i.exec(sql)?.[1] ?? '';
  return {
    sql,
    location: where,
    whereClause,
    table: /\b(?:FROM|UPDATE)\s+([\w.]+)/i.exec(sql)?.[1] ?? null,
    equality,
    range,
    order: orderBy.split(',').map((c) => /^\s*(?:\w+\.)?(\w+)/.exec(c)?.[1]).filter(Boolean),
  };
}

/** 引用符とコメントの中の ; を無視して文に分ける。 */
function splitSql(text, file) {
  const statements = [];
  let buffer = '';
  let quote = null;
  let start = 0; // 文の最初の文字（先行するコメントと空白は含めない）
  const flush = () => {
    if (/\b(?:SELECT|UPDATE|DELETE)\b/i.test(buffer.replace(/--[^\n]*/g, ''))) {
      statements.push(parseStatement(buffer, `${file}:${text.slice(0, start).split('\n').length}`));
    }
    buffer = '';
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (!quote && text.startsWith('--', i)) {
      const end = text.indexOf('\n', i);
      i = (end < 0 ? text.length : end) - 1;
    } else if (!quote && text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2);
      buffer += ' ';
      i = end < 0 ? text.length : end + 1;
    } else if (ch === ';' && !quote) {
      flush();
    } else {
      if ((ch === "'" || ch === '"') && (!quote || quote === ch)) quote = quote ? null : ch;
      if (buffer.trim() === '') start = i;
      buffer += ch;
    }
  }
  flush();
  return statements;
}

/** 文字列・テンプレートリテラルのうち SQL 文とみなせるもの。${...} はプレースホルダに置き換える。 */
function sqlInSource(file) {
  const src = JsSource.load(file);
  return src.literals.flatMap(({ start, end }) => {
    let sql = '';
    for (let i = start + 1; i < end - 1; i++) {
      if (src.code[i] === '$' && src.code[i + 1] === '{') {
        sql += ':param';
        i = src.closeOf(i + 1);
      } else {
        sql += src.text[i];
      }
    }
    const isSql = /^\s*(?:WITH\b[\s\S]*)?(?:SELECT\b[\s\S]+\bFROM|UPDATE\b[\s\S]+\bSET|DELETE\s+FROM)\b/i.test(sql);
    return isSql ? [parseStatement(sql, `${displayPath(file)}:${src.lineAt(start)}`)] : [];
  });
}

const pattern = (regex, target = 'sql') => (stmt) => regex.test(stmt[target]);
const offsetOf = (stmt) => {
  const m = /\bOFFSET\s+(\d+)|\bLIMIT\s+(\d+)\s*,/i.exec(stmt.sql);
  return Number(m?.[1] ?? m?.[2] ?? 0);
};

const RULES = [
  { id: 'SQ001', test: pattern(/\bSELECT\s+(?:DISTINCT\s+)?\*/i), problem: 'SELECT * で不要列を取得', fix: '必要な列を列挙（カバリングインデックスの余地も生まれる）' },
  { id: 'SQ002', test: pattern(/\bLIKE\s+'%/i), problem: '前方ワイルドカード LIKE は B-tree インデックスが使えない', fix: '全文検索 / pg_trgm（GIN）/ 検索エンジンを検討' },
  {
    id: 'SQ003', test: pattern(/\b(?:LOWER|UPPER|DATE|YEAR|MONTH|SUBSTR(?:ING)?|CAST|COALESCE|TRIM)\s*\(\s*\w+/i, 'whereClause'),
    problem: 'WHERE 句で列に関数を適用（インデックスが効かない）', fix: '条件を列側を裸にした範囲条件へ書き換えるか、式インデックスを作成',
  },
  { id: 'SQ004', test: pattern(/\bNOT\s+IN\s*\(\s*SELECT\b/i), problem: 'NOT IN (サブクエリ) は NULL で結果が空になる危険と性能問題', fix: 'NOT EXISTS か LEFT JOIN ... IS NULL へ' },
  { id: 'SQ005', test: (stmt) => offsetOf(stmt) >= 1000, problem: '大きな OFFSET は読み飛ばし行も走査される', fix: 'キーセットページネーション（WHERE id > :last_id ORDER BY id LIMIT n）へ' },
  {
    id: 'SQ006',
    test: (stmt) => /\bOR\b/i.test(stmt.whereClause) && new Set([...stmt.equality, ...stmt.range, ...columnsBefore(String.raw`\bLIKE\b`, stmt.whereClause)]).size > 1,
    problem: '複数列にまたがる条件に OR があり、インデックスが効きにくい', fix: 'UNION ALL への分割、または各列のインデックス + 実行計画で Bitmap/Index Merge を確認',
  },
];

/** 等価条件 → 範囲条件（有効なのは 1 列まで）→ ORDER BY の順に複合インデックスを組む。 */
function suggestIndex(stmt, dialect) {
  const columns = [...new Set([...stmt.equality, ...stmt.range.slice(0, 1), ...stmt.order])].slice(0, 4);
  if (!stmt.table || columns.length === 0) return null;
  const name = `idx_${stmt.table.split('.').at(-1)}_${columns.join('_')}`.slice(0, 63);
  return `CREATE INDEX${dialect === 'postgres' ? ' CONCURRENTLY' : ''} ${name} ON ${stmt.table} (${columns.join(', ')});`;
}

runCli(
  {
    description: 'SQL アンチパターンとインデックス候補を出力する。JS/TS を渡すと文字列内の SQL を対象にする。',
    usage: 'sql-optimize.mjs <.sql / .log / .js / .ts / ディレクトリ> [--dialect postgres|mysql]',
    version: VERSION,
    options: { dialect: { type: 'string', default: 'postgres' } },
    minPositionals: 1,
    maxPositionals: 1,
  },
  ({ values, positionals: [target] }) => {
    const dialect = oneOf('dialect', values.dialect, ['postgres', 'mysql']);
    const statements = collectFiles(target, [...JS_EXTENSIONS, '.sql']).flatMap((file) =>
      JS_EXTENSIONS.includes(path.extname(file)) ? sqlInSource(file) : splitSql(readText(file), displayPath(file)));
    const advices = statements.flatMap((stmt) =>
      RULES.filter((rule) => rule.test(stmt)).map((rule) => [stmt.location, rule.id, rule.problem, rule.fix]));
    const indexes = statements.flatMap((stmt) => {
      const ddl = suggestIndex(stmt, dialect);
      return ddl ? [`- ${stmt.location}: \`${ddl}\``] : [];
    });
    console.log(`対象ステートメント: ${statements.length} 件\n\n## アンチパターン\n`);
    console.log(advices.length > 0 ? table(['場所', 'ルール', '問題', '改善'], advices) : 'なし');
    console.log(`\n## インデックス候補（既存インデックスと実行計画で要検証）\n\n${indexes.join('\n') || 'なし'}`);
  },
);
