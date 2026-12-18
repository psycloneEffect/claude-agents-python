/** perf-review 補助スクリプト: N+1・直列 await・線形探索の繰り返しなどを検出する。 */
import { collectFiles, displayPath, runCli, table } from '../../_shared/cli.mjs';
import { JsSource } from '../../_shared/js-source.mjs';

const VERSION = '1.0.0';
/** ORM 固有で、レシーバを見なくても DB アクセスと判断できるメソッド */
const ORM_CALL =
  /\.(findUnique|findUniqueOrThrow|findFirst|findFirstOrThrow|findMany|findOne|findOneBy|findAll|findById|findByPk|findAndCountAll|countDocuments|\$queryRaw|\$executeRaw)\b/g;
/** 一般的な名前なので、レシーバが DB らしいときだけ数えるメソッド */
const GENERIC_CALL =
  /([\w$]+)(?:\([^()]*\))?\.(get|query|execute|create|update|delete|insert|upsert|save|all|run|select|first|count|find)\s*(?:<[^<>()]*>)?\(/g;
const DB_RECEIVER = /^(prisma|db|database|knex|pool|client|conn|connection|sequelize|em|entityManager|\w*(?:repo|repository|model|dao|collection))$/i;
const HTTP_CALL = /(?<![.\w$])(?:fetch|got|axios(?:\.\w+)?|ky(?:\.\w+)?)\s*\(/g;
const SYNC_IO =
  /\b(?:readFileSync|writeFileSync|appendFileSync|readdirSync|statSync|existsSync|execSync|execFileSync|spawnSync|pbkdf2Sync|scryptSync|gzipSync|gunzipSync)\s*\(/g;

const within = (outer, at) => at >= outer.bodyStart && at < outer.bodyEnd;

/** ループ本体の中での一致。位置はファイル先頭からのオフセット。 */
function matchesInLoops(src, regex) {
  return src.loops.flatMap((loop) =>
    [...src.code.slice(loop.bodyStart, loop.bodyEnd).matchAll(regex)]
      .map((m) => ({ m, loop, at: loop.bodyStart + m.index })));
}

function queryInLoop(src) {
  const calls = [
    ...matchesInLoops(src, ORM_CALL).map(({ m, at }) => ({ at: at + 1, name: `.${m[1]}()` })),
    ...matchesInLoops(src, GENERIC_CALL)
      .filter(({ m }) => DB_RECEIVER.test(m[1]))
      .map(({ m, at }) => ({ at, name: `${m[1]}.${m[2]}()` })),
    ...matchesInLoops(src, HTTP_CALL).map(({ m, at }) => ({ at, name: `${m[0].replace(/\s*\($/, '')}()` })),
  ];
  return calls.map(({ at, name }) => ({
    at,
    message: `ループ内で \`${name}\` を呼び出し（N+1 の疑い）`,
    hint: 'O(n) 回の往復 → 一括取得（IN 句 / include / DataLoader）で O(1) 回',
  }));
}

function linearSearchInLoop(src) {
  return matchesInLoops(src, /(?<![.\w$])([\w$]+)\.(find|findIndex|includes|indexOf)\s*\(/g)
    .filter(({ m, loop }) => {
      // ループ内で作られた値（要素そのもの・その場の文字列）への検索は対象外
      const callback = src.functions.find((fn) => fn.bodyStart === loop.bodyStart);
      const header = `${src.code.slice(loop.start, loop.bodyEnd)}\n${callback?.params.map((p) => `const ${p.name}`).join('\n') ?? ''}`;
      const name = m[1].replaceAll('$', '\\$');
      return !new RegExp(`\\b(?:const|let|var)\\s+(?:${name}\\b|[[{][^=;]*\\b${name}\\b)`).test(header);
    })
    .map(({ m, at }) => ({
      at,
      message: `ループ内で \`${m[1]}.${m[2]}()\` の線形探索を繰り返している（配列の場合）`,
      hint: 'O(n*m) → Map / Set で索引化して O(n+m)',
    }));
}

function nestedLoops(src) {
  return src.loops.flatMap((outer) => {
    const inner = src.loops.find((loop) => within(outer, loop.start));
    return inner
      ? [{ at: inner.start, message: '多重ループ。内側が検索目的なら Map / Set で索引化', hint: 'O(n*m) → O(n+m)' }]
      : [];
  });
}

function sequentialAwait(src) {
  return src.loops.filter((loop) => loop.kind === 'for').flatMap((loop) => {
    const owner = src.enclosingFunction(loop.start);
    const hit = [...src.code.slice(loop.bodyStart, loop.bodyEnd).matchAll(/(?<![.\w$])await\b/g)]
      .map((m) => loop.bodyStart + m.index)
      .find((at) => src.enclosingFunction(at) === owner);
    return hit === undefined ? [] : [{
      at: hit,
      message: 'for ループ内の await は 1 件ずつ直列に待つ。前の結果に依存しないなら並列化できる',
      hint: '待ち時間の合計 → Promise.all（件数が多いなら同時実行数を制限）で最大値',
    }];
  });
}

function spreadInReduce(src) {
  return src.loops.filter((loop) => src.code.startsWith('reduce', loop.start)).flatMap((loop) => {
    const callback = src.functions.find((fn) => fn.bodyStart === loop.bodyStart);
    const accumulator = callback?.params[0]?.name.replaceAll('$', '\\$');
    if (!accumulator || callback.params[0].pattern) return [];
    const m = new RegExp(`\\.\\.\\.${accumulator}\\b|\\b${accumulator}\\.concat\\s*\\(`).exec(src.code.slice(loop.bodyStart, loop.bodyEnd));
    return m ? [{
      at: loop.bodyStart + m.index,
      message: 'reduce の中で累積値を毎回コピーしている。push / 代入か for...of に変える',
      hint: 'O(n^2) → O(n)',
    }] : [];
  });
}

function blockingIo(src) {
  return [...src.code.matchAll(SYNC_IO)].flatMap((m) => {
    const fn = src.enclosingFunction(m.index);
    const handlesRequest = fn?.async || fn?.params.some((p) => /^(req|res|request|reply|ctx|c)$/.test(p.name));
    return handlesRequest ? [{
      at: m.index,
      message: `非同期処理・リクエスト処理の中の同期 I/O \`${m[0].replace(/\s*\($/, '')}\`。イベントループ全体が止まる`,
      hint: '全リクエストの待ち → 非同期版で解消',
    }] : [];
  });
}

function selectStar(src) {
  return src.literals.flatMap(({ start, end }) =>
    [...src.text.slice(start, end).matchAll(/SELECT\s+\*/gi)].map((m) => ({
      at: start + m.index, message: 'SELECT * は不要列の転送とカバリングインデックス不使用を招く', hint: '転送量削減',
    })));
}

// 同じ行に複数のルールが当たった場合は、先に書かれた（より具体的な）ルールだけを報告する
const RULES = [
  { id: 'PR001', check: queryInLoop },
  { id: 'PR002', check: linearSearchInLoop },
  { id: 'PR003', check: spreadInReduce },
  { id: 'PR004', check: sequentialAwait },
  { id: 'PR005', check: nestedLoops },
  { id: 'PR006', check: blockingIo },
  { id: 'PR007', check: selectStar },
];

runCli(
  { description: 'JS/TS のパフォーマンス劣化パターンを検出する。', usage: 'perf-review.mjs [パス ...]', version: VERSION, maxPositionals: Infinity },
  ({ positionals }) => {
    const files = (positionals.length > 0 ? positionals : ['.']).flatMap((target) => collectFiles(target));
    const rows = files.flatMap((file) => {
      const src = JsSource.load(file);
      const byLine = new Map();
      for (const rule of RULES) {
        for (const issue of rule.check(src)) {
          const line = src.lineAt(issue.at);
          if (!byLine.has(line)) byLine.set(line, [`${displayPath(file)}:${line}`, rule.id, issue.message, issue.hint]);
        }
      }
      return [...byLine].sort(([a], [b]) => a - b).map(([, row]) => row);
    });
    console.log(rows.length === 0
      ? 'パターン検出による所見はありません。'
      : table(['場所', 'ルール', '内容', '計算量・待ち時間の目安'], rows));
  },
);
