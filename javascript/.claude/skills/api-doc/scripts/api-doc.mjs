/** api-doc 補助スクリプト: ルーティング定義を抽出し OpenAPI 3.1 のドラフト（JSON）を生成する。 */
import { collectFiles, displayPath, isTestFile, runCli } from '../../_shared/cli.mjs';
import { JsSource } from '../../_shared/js-source.mjs';

const VERSION = '1.0.0';
const METHODS = 'get|post|put|patch|delete|options|head';
const ROUTER_NAME = /^(?:app|fastify|server|\w*router|\w*routes?)$/i;
const ROUTER_DECLARATION =
  /\b(?:const|let|var)\s+([\w$]+)\s*(?::[^=\n]+)?=\s*(?:express\s*\(|express\.Router\s*\(|Router\s*\(|[fF]astify\s*\(|new\s+(?:Hono|OpenAPIHono|Elysia|Router|KoaRouter)\b)/g;

/** 各フレームワークのパス表記（:id / :id(\d+) / *splat）を OpenAPI の {id} にそろえる。 */
function normalize(...segments) {
  const joined = `/${segments.join('/')}`
    .replace(/:(\w+)(?:\([^)]*\))?[?*+]?/g, '{$1}')
    .replace(/\*(\w*)/g, (_, name) => `{${name || 'wildcard'}}`)
    .replace(/\/{2,}/g, '/');
  return joined.length > 1 ? joined.replace(/\/$/, '') : joined;
}

/** 呼び出しの最後の引数が識別子ならハンドラ名とみなす。 */
function handlerOf(src, open) {
  return /(?:^|,)\s*([\w$.]+)\s*,?\s*$/.exec(src.code.slice(open + 1, src.closeOf(open)))?.[1].split('.').at(-1) ?? null;
}

/** Express / Koa / Fastify / Hono の `router.get('/path', handler)` 系。 */
function callRoutes(src, mounts) {
  const declared = new Set([...src.matches(ROUTER_DECLARATION)].map((m) => m[1]));
  const isRouter = (name) => declared.has(name) || ROUTER_NAME.test(name);
  const chained = /\bnew\s+(?:Hono|OpenAPIHono|Elysia)\b/.test(src.code);
  const prefixes = new Map();
  for (const m of src.matches(/\b([\w$]+)\.(?:use|route|register)\s*\(\s*["'`](\/[^"'`]*)["'`]\s*,/g)) {
    const child = handlerOf(src, m.index + m[0].indexOf('('));
    if (!child || !isRouter(m[1])) continue;
    if (declared.has(child)) prefixes.set(child, m[2]);
    else mounts.push(`${displayPath(src.path)}:${src.lineAt(m.index)} ${m[2]} → ${child}`);
  }

  const routes = [];
  const add = (at, method, path, handler, router) =>
    routes.push({ at, method: method.toLowerCase(), path: normalize(prefixes.get(router) ?? '', path), handler });

  for (const m of src.matches(new RegExp(`(?:([\\w$]+)|\\))\\s*\\.(${METHODS})\\s*(?:<[^()]*>)?\\(\\s*["'\`](\\/[^"'\`]*|\\*)["'\`]`, 'g'))) {
    if (m[1] ? !isRouter(m[1]) : !chained) continue;
    add(m.index, m[2], m[3], handlerOf(src, m.index + m[0].lastIndexOf('(', m[0].length - m[3].length - 2)), m[1]);
  }
  // router.route('/books').get(list).post(create)
  for (const m of src.matches(/\b([\w$]+)\.route\s*\(\s*["'`](\/[^"'`]*)["'`]\s*\)/g)) {
    if (!isRouter(m[1])) continue;
    const next = new RegExp(`\\s*\\.(${METHODS})\\s*\\(`, 'y');
    next.lastIndex = m.index + m[0].length;
    for (let call = next.exec(src.code); call; call = next.exec(src.code)) {
      const open = next.lastIndex - 1;
      add(call.index, call[1], m[2], handlerOf(src, open), m[1]);
      next.lastIndex = src.closeOf(open) + 1;
    }
  }
  // fastify.route({ method: ['GET'], url: '/x', handler })
  for (const m of src.matches(/\b([\w$]+)\.route\s*\(\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    const config = src.text.slice(open, src.closeOf(open));
    const path = /\b(?:url|path)\s*:\s*["'`]([^"'`]+)/.exec(config)?.[1];
    const methods = /\bmethod\s*:\s*(\[[^\]]*\]|["'`]\w+["'`])/.exec(config)?.[1].match(/\w+/g) ?? [];
    const handler = /\bhandler\s*:\s*([\w$]+)\s*[,}\n]/.exec(`${config}}`)?.[1] ?? null;
    if (path) for (const method of methods) add(m.index, method, path, handler, m[1]);
  }
  return routes;
}

/** NestJS の @Controller + @Get など。 */
function nestRoutes(src) {
  const controllers = [...src.matches(/@Controller\s*\(\s*(?:["'`]([^"'`]*)["'`])?/g)];
  return controllers.flatMap((controller) => {
    const cls = src.classes.find((c) => c.start > controller.index);
    if (!cls) return [];
    const methods = src.functions.filter((fn) => fn.owner === cls.name && fn.start > cls.bodyStart);
    return [...src.matches(/@(Get|Post|Put|Patch|Delete|Options|Head)\s*\(\s*(?:["'`]([^"'`]*)["'`])?/g)]
      .filter((m) => m.index > cls.bodyStart && m.index < cls.bodyEnd)
      .map((m) => ({
        at: m.index,
        method: m[1].toLowerCase(),
        path: normalize(controller[1] ?? '', m[2] ?? ''),
        handler: methods.find((fn) => fn.start > m.index)?.name ?? null,
      }));
  });
}

/** Next.js App Router の app/**\/route.ts。パスはディレクトリ構成から決まる。 */
function nextRoutes(src) {
  const dir = /(?:^|\/)app\/(?:(.*)\/)?route\.[cm]?[jt]sx?$/.exec(displayPath(src.path));
  if (!dir) return [];
  const path = (dir[1] ?? '')
    .split('/')
    .filter((segment) => !/^(?:\(.*\)|@.*)$/.test(segment))
    .map((segment) => segment.replace(/^\[{1,2}(?:\.\.\.)?([^\]]+)\]{1,2}$/, ':$1'));
  return src.functions
    .filter((fn) => fn.exported === 'named' && /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(fn.name))
    .map((fn) => ({ at: fn.start, method: fn.name.toLowerCase(), path: normalize(...path), handler: null }));
}

function buildOpenApi(title, version, routes) {
  const used = new Set();
  const paths = {};
  for (const route of routes) {
    const params = [...route.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
    // operationId は仕様全体で一意でなければならない
    const base = route.handler ?? `${route.method}${route.path.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('') || 'Root'}`;
    let operationId = base;
    for (let n = 2; used.has(operationId); n++) operationId = `${base}${n}`;
    used.add(operationId);
    (paths[route.path] ??= {})[route.method] = {
      operationId,
      summary: 'TODO',
      description: `Source: ${route.source}`,
      parameters: params.map((name) => ({ name, in: 'path', required: true, schema: { type: 'string' } })),
      ...(/^(?:post|put|patch)$/.test(route.method) && {
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
      }),
      responses: { 200: { description: 'TODO' } },
    };
  }
  const sorted = Object.fromEntries(Object.entries(paths).sort(([a], [b]) => (a < b ? -1 : 1)));
  return { openapi: '3.1.0', info: { title, version }, paths: sorted };
}

runCli(
  {
    description: 'Express / Koa / Fastify / Hono / NestJS / Next.js のルートから OpenAPI 3.1 ドラフトを標準出力に書く。',
    usage: 'api-doc.mjs [パス] [--title "Service API"] [--api-version 0.1.0]',
    version: VERSION,
    options: { title: { type: 'string', default: 'API' }, 'api-version': { type: 'string', default: '0.1.0' } },
    maxPositionals: 1,
  },
  ({ values, positionals: [target = '.'] }) => {
    const mounts = [];
    const routes = new Map();
    for (const file of collectFiles(target).filter((f) => !isTestFile(f))) {
      const src = JsSource.load(file);
      const found = [...callRoutes(src, mounts), ...nestRoutes(src), ...nextRoutes(src)].sort((a, b) => a.at - b.at);
      for (const route of found) {
        const key = `${route.method} ${route.path}`;
        if (!routes.has(key)) routes.set(key, { ...route, source: `${displayPath(file)}:${src.lineAt(route.at)}` });
      }
    }
    console.log(JSON.stringify(buildOpenApi(values.title, values['api-version'], [...routes.values()]), null, 2));
    console.error(`抽出エンドポイント数: ${routes.size}`);
    if (mounts.length > 0) console.error(`別ファイルのルーターに付く接頭辞（未反映。手動で付与する）:\n${mounts.map((m) => `- ${m}`).join('\n')}`);
  },
);
