/** security-check 補助スクリプト: OWASP Top 10 観点で JS/TS の危険な書き方を検出する。 */
import { JS_EXTENSIONS, collectFiles, displayPath, runCli, table } from '../../_shared/cli.mjs';
import { JsSource, SECRET_PATTERN } from '../../_shared/js-source.mjs';

const VERSION = '1.0.0';
const EXTENSIONS = [...JS_EXTENSIONS, '.vue', '.svelte', '.astro'];
const SEVERITIES = ['High', 'Medium', 'Low'];
/** リクエスト由来の値（Express / Koa / Fastify / Hono / Next.js） */
const REQUEST = String.raw`(?:req|request|ctx|c)\.(?:params|query|body|headers|cookies|url|req|request|nextUrl)`;

// ルールの追加はこの配列に 1 件足すだけでよい。pattern はコメント・文字列の外で始まる一致だけを数える。
// requires を書くと、ファイルのどこかがそれに一致する場合だけ適用する（同名の無関係なメソッドを避ける）。
const RULES = [
  {
    id: 'SC001', owasp: 'A03 Injection', severity: 'High',
    pattern: /\b(?:execute|query|raw|\$queryRawUnsafe|\$executeRawUnsafe)\s*\(\s*(?:`[^`]*\$\{|["'][^"'\n]*["']\s*\+)/gi,
    message: 'SQL を文字列連結・テンプレートで組み立てている。プレースホルダを使う（タグ付きの sql`...` は対象外）',
  },
  {
    id: 'SC002', owasp: 'A03 Injection', severity: 'High',
    pattern: /(?<![.\w$])eval\s*\(|\bnew\s+Function\s*\(|\bset(?:Timeout|Interval)\s*\(\s*["'`]|\bvm\.runIn\w+\s*\(/g,
    message: '文字列をコードとして実行している。外部入力が届けば任意コード実行',
  },
  {
    id: 'SC003', owasp: 'A03 Injection', severity: 'High',
    pattern: /\b(?:child_process|cp)\.exec(?:Sync)?\s*\(|(?<![.\w$])exec(?:Sync)?\s*\(|\bshell\s*:\s*true\b/g,
    requires: /\bchild_process\b|\bshell\s*:\s*true\b/,
    message: 'シェル経由のコマンド実行。execFile / spawn に引数配列で渡す',
  },
  {
    id: 'SC004', owasp: 'A03 Injection (NoSQL)', severity: 'High',
    pattern: new RegExp(String.raw`\.(?:find|findOne|findOneAndUpdate|updateOne|updateMany|deleteOne|deleteMany|where)\s*\(\s*${REQUEST}\b`, 'g'),
    message: 'リクエストのオブジェクトをそのまま検索条件にしている。{ $ne: null } などの演算子を注入される',
  },
  {
    id: 'SC005', owasp: 'A03 Injection (XSS)', severity: 'Medium',
    pattern: /\.(?:innerHTML|outerHTML)\s*\+?=(?!=)|\bdangerouslySetInnerHTML\b|\bv-html\s*=|\{@html\b|\bset:html\s*=|\.insertAdjacentHTML\s*\(|\bdocument\.write(?:ln)?\s*\(/g,
    message: 'エスケープを回避した HTML 挿入。textContent か DOMPurify 等のサニタイズを通す',
  },
  {
    id: 'SC006', owasp: 'A02 Cryptographic Failures', severity: 'Medium',
    pattern: /\bcreateHash\s*\(\s*["'`](?:md5|sha1)["'`]/gi,
    message: '弱いハッシュ。パスワードには argon2 / bcrypt / scrypt、改ざん検知には SHA-256 以上',
  },
  {
    id: 'SC007', owasp: 'A02 Cryptographic Failures', severity: 'Medium',
    pattern: /\b\w*(?:token|secret|password|session|nonce|otp|salt)\w*\s*[:=][^;\n]*\bMath\.random\s*\(/gi,
    message: 'Math.random は予測可能。crypto.randomUUID / randomBytes / getRandomValues を使う',
  },
  {
    id: 'SC008', owasp: 'A07 Identification and Authentication Failures', severity: 'High',
    pattern: SECRET_PATTERN,
    message: '認証情報のハードコード',
  },
  {
    id: 'SC009', owasp: 'A07 Identification and Authentication Failures', severity: 'Medium',
    pattern: /\brejectUnauthorized\s*:\s*false\b|\bNODE_TLS_REJECT_UNAUTHORIZED\b["'\]]*\s*=/g,
    message: 'TLS 証明書検証の無効化',
  },
  {
    id: 'SC010', owasp: 'A07 Identification and Authentication Failures', severity: 'High',
    pattern: /\bjwt\.decode\s*\(|\balgorithms?\s*:\s*\[?\s*["'`]none["'`]/gi,
    message: 'JWT の署名を検証していない可能性。decode ではなく verify を使い、algorithms を固定する',
  },
  {
    id: 'SC011', owasp: 'A07 Identification and Authentication Failures', severity: 'Medium',
    pattern: /\b(?:localStorage|sessionStorage)\.setItem\s*\(\s*["'`][^"'`\n]*(?:token|jwt|secret|session)|\bhttpOnly\s*:\s*false\b/gi,
    message: '認証トークンが JavaScript から読める場所にある。XSS で奪われる。HttpOnly + Secure な Cookie へ',
  },
  {
    id: 'SC012', owasp: 'A01 Broken Access Control', severity: 'High',
    pattern: new RegExp(String.raw`\b(?:readFile|readFileSync|createReadStream|sendFile|unlink|writeFile|join|resolve)\s*\([^;\n]*\b${REQUEST}\b`, 'g'),
    message: 'リクエスト由来のパスでファイルに触れている。resolve 後に基準ディレクトリ内か確認する（パストラバーサル）',
  },
  {
    id: 'SC013', owasp: 'A01 Broken Access Control', severity: 'Medium',
    pattern: new RegExp(String.raw`\bredirect\s*\(\s*(?:\d+\s*,\s*)?${REQUEST}\b`, 'g'),
    message: 'リクエスト由来の URL へのリダイレクト（オープンリダイレクト）。許可リストで検証する',
  },
  {
    id: 'SC014', owasp: 'A08 Software and Data Integrity Failures', severity: 'High',
    pattern: new RegExp(String.raw`(?:\.merge|\.defaultsDeep|\bmerge|\bdeepmerge|\bextend)\s*\([^;\n]*\b${REQUEST}\b|\bunserialize\s*\(`, 'g'),
    message: '外部入力の深いマージ・デシリアライズ。__proto__ によるプロトタイプ汚染や任意コード実行のおそれ',
  },
  {
    id: 'SC015', owasp: 'A05 Security Misconfiguration', severity: 'Medium',
    pattern: /["'`]?Access-Control-Allow-Origin["'`]?\s*[,:]\s*["'`]\*|\borigin\s*:\s*(?:["'`]\*["'`]|true\b)|(?<![.\w$])cors\s*\(\s*\)/gi,
    message: '任意のオリジンを許可する CORS 設定',
  },
  {
    id: 'SC016', owasp: 'A10 SSRF', severity: 'Medium',
    pattern: new RegExp(String.raw`(?<![.\w$])(?:fetch|got|axios(?:\.\w+)?)\s*\(\s*${REQUEST}\b`, 'g'),
    message: 'リクエスト由来の URL へサーバーからアクセスしている可能性。宛先を許可リストで制限する',
  },
];

/** `exec(args) { ... }` のような、同名メソッドの定義そのものか。 */
const isDefinition = (src, at) => src.functions.some((fn) => fn.kind === 'method' && at >= fn.start && at < fn.bodyStart);

runCli(
  {
    description: 'OWASP Top 10 (2021) の観点で危険な書き方を検出する。High があれば終了コード 1。',
    usage: 'security-check.mjs [パス ...]',
    version: VERSION,
    maxPositionals: Infinity,
  },
  ({ positionals }) => {
    const files = (positionals.length > 0 ? positionals : ['.']).flatMap((target) => collectFiles(target, EXTENSIONS));
    const findings = files.flatMap((file) => {
      const src = JsSource.load(file);
      return RULES.filter((rule) => !rule.requires || rule.requires.test(src.text)).flatMap((rule) =>
        [...src.matches(rule.pattern)].filter((m) => !isDefinition(src, m.index)).map((m) => ({ ...rule, file, line: src.lineAt(m.index) })));
    });
    if (findings.length === 0) {
      console.log('パターン検出による所見はありません（設計上のリスクは別途確認が必要）。');
      return 0;
    }
    findings.sort((a, b) =>
      SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || a.file.localeCompare(b.file) || a.line - b.line);
    console.log(table(
      ['重大度', 'OWASP', '場所', 'ルール', '内容'],
      findings.map((f) => [f.severity, f.owasp, `${displayPath(f.file)}:${f.line}`, f.id, f.message]),
    ));
    return findings.some((f) => f.severity === 'High') ? 1 : 0;
  },
);
