// UI check: loads the built Webview bundle in headless Chrome under the same CSP the extension uses,
// feeds it simulated host messages (this is a harness, not an agent run), and checks rendering,
// themes, layouts, narrow widths, keyboard use and that hostile Markdown cannot run script.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist', 'webview');
const shots = join(root, 'docs', 'screenshots');
mkdirSync(shots, { recursive: true });
if (!existsSync(join(dist, 'index.js'))) throw new Error('Run "npm run build:web" first.');

const chrome = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
].find((p) => p && existsSync(p));
if (!chrome) throw new Error('No Chrome or Edge found. Set CHROME_PATH.');

const nonce = 'ui-check-nonce';
const server = createServer((req, res) => {
  if (req.url === '/') {
    res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "default-src 'none'; img-src 'self' data:; style-src 'self'; font-src 'self'; script-src 'nonce-" + nonce + "'" });
    res.end(
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/index.css"></head><body><div id="root"></div><script type="module" nonce="' +
        nonce +
        '" src="/index.js"></script></body></html>',
    );
  } else if (req.url === '/index.js' || req.url === '/index.css') {
    res.writeHead(200, { 'content-type': req.url.endsWith('js') ? 'text/javascript' : 'text/css' });
    res.end(readFileSync(join(dist, req.url)));
  } else if (req.url === '/favicon.ico') {
    res.writeHead(204).end();
  } else {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = 'http://127.0.0.1:' + server.address().port + '/';

const DARK = {
  '--vscode-foreground': '#cccccc',
  '--vscode-editor-background': '#1e1e1e',
  '--vscode-panel-border': '#454545',
  '--vscode-button-background': '#0e639c',
  '--vscode-button-foreground': '#ffffff',
  '--vscode-button-secondaryBackground': '#3a3d41',
  '--vscode-button-secondaryForeground': '#ffffff',
  '--vscode-input-background': '#3c3c3c',
  '--vscode-input-foreground': '#cccccc',
  '--vscode-descriptionForeground': '#9d9d9d',
  '--vscode-textCodeBlock-background': '#2a2d2e',
  '--vscode-sideBar-background': '#252526',
  '--vscode-focusBorder': '#007fd4',
  '--vscode-textLink-foreground': '#3794ff',
  '--vscode-errorForeground': '#f48771',
  '--vscode-badge-background': '#4d4d4d',
  '--vscode-badge-foreground': '#ffffff',
  '--vscode-editorWidget-background': '#252526',
  '--vscode-progressBar-background': '#0e70c0',
};
const LIGHT = {
  '--vscode-foreground': '#3b3b3b',
  '--vscode-editor-background': '#ffffff',
  '--vscode-panel-border': '#cecece',
  '--vscode-button-background': '#005fb8',
  '--vscode-button-foreground': '#ffffff',
  '--vscode-button-secondaryBackground': '#e5e5e5',
  '--vscode-button-secondaryForeground': '#3b3b3b',
  '--vscode-input-background': '#ffffff',
  '--vscode-input-foreground': '#3b3b3b',
  '--vscode-descriptionForeground': '#717171',
  '--vscode-textCodeBlock-background': '#f3f3f3',
  '--vscode-sideBar-background': '#f8f8f8',
  '--vscode-focusBorder': '#005fb8',
  '--vscode-textLink-foreground': '#005fb8',
  '--vscode-errorForeground': '#a1260d',
  '--vscode-badge-background': '#c4c4c4',
  '--vscode-badge-foreground': '#333333',
  '--vscode-editorWidget-background': '#f8f8f8',
  '--vscode-progressBar-background': '#005fb8',
};

const caps = {
  streaming: 'delta',
  structuredEvents: true,
  resume: true,
  noTools: 'verified',
  readOnly: 'verified',
  workspaceWrite: 'documented',
  usage: true,
  cost: true,
  modelList: false,
  stdinPrompt: true,
  notes: ['Example capability note.'],
};
const prov = (id, name, extra = {}) => ({
  id,
  displayName: name,
  enabled: true,
  installed: true,
  version: '1.0.0',
  executablePath: 'C:/tools/' + id + '.exe',
  auth: { state: 'authenticated', detail: 'Signed in' },
  capabilities: caps,
  health: { state: 'ready', message: 'Ready.', checkedAt: new Date().toISOString() },
  docsUrl: 'https://example.com',
  installHint: 'Install it.',
  loginHint: 'Sign in.',
  isCustom: false,
  models: { supported: true, list: id === 'claude' ? ['fable', 'opus', 'sonnet'] : [], note: 'n/a' },
  ...extra,
});
const providers = [
  prov('claude', 'Claude Code'),
  prov('codex', 'OpenAI Codex'),
  prov('copilot', 'GitHub Copilot CLI', { auth: { state: 'unauthenticated', detail: 'Not signed in' }, health: { state: 'needs-setup', message: 'Sign in required.', checkedAt: '' } }),
  prov('pi', 'PI Agent', {
    auth: { state: 'unknown', detail: 'Cannot be checked' },
    health: { state: 'unverified', message: 'Installed, but sign-in cannot be checked without sending a request.', checkedAt: '' },
  }),
];
const settings = {
  providers: { enabled: ['claude', 'codex', 'copilot', 'pi'], default: ['claude', 'codex'], executablePaths: {}, models: {} },
  execution: { defaultMode: 'compare', contextMode: 'explicit', maxParallel: 4, timeoutSeconds: 300, globalTimeoutSeconds: 900, retryMaxAttempts: 1, persistProviderSessions: false },
  ui: { layout: 'grid' },
  storage: { location: '' },
  worktree: { root: '', verifyCommand: [] },
  sessions: { retentionDays: 90 },
  logging: { level: 'info' },
  context: { maxBytes: 200000, ignorePatterns: [], redactSecrets: true },
  evaluation: {
    defaultRubric: [
      { id: 'accuracy', name: 'Technical accuracy', weight: 30 },
      { id: 'security', name: 'Security and compliance', weight: 25 },
      { id: 'completeness', name: 'Completeness', weight: 20 },
      { id: 'feasibility', name: 'Implementation feasibility', weight: 15 },
      { id: 'maintainability', name: 'Maintainability', weight: 10 },
    ],
    judges: [],
    blind: true,
  },
  security: { policy: 'strict', allowUnrestrictedAgents: false },
  customAgents: [],
  export: { includeRawLogs: false },
};
const HOSTILE = '<script>window.__xss=1</script><img src=x onerror="window.__xss=2">\n\n[click](javascript:window.__xss=3)\n\n';
const run = (runId, providerId, status, text, extra = {}) => ({
  runId,
  providerId,
  role: 'response',
  status,
  attempt: 1,
  model: 'demo-model',
  text,
  tools: [],
  warnings: [],
  queuedAt: new Date().toISOString(),
  startedAt: new Date(Date.now() - 4000).toISOString(),
  endedAt: status === 'RUNNING' ? undefined : new Date().toISOString(),
  usage: status === 'COMPLETED' ? { totalTokens: 1234, costUsd: 0.0123, source: 'provider' } : undefined,
  dispatched: { text: 'p', hash: 'abcdef1234567890', transformations: [], chars: 20 },
  ...extra,
});
const code = '## Plan\n\nUse a **queue**.\n\n~~~ts\nexport function add(a: number, b: number) {\n  return a + b; // sum\n}\n~~~\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n' + 'Long line '.repeat(60);
const session = (n) => ({
  schema: 1,
  id: 'demo-session',
  title: 'Refactor the importer',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  workspaceId: 'w',
  workspaceName: 'demo',
  mode: 'compare',
  contextMode: 'explicit',
  prompt: { raw: 'Refactor', resolved: 'Refactor', variables: {}, unresolved: [], hash: 'deadbeefcafe1234', createdAt: '' },
  agents: [],
  settings: { timeoutSeconds: 300, globalTimeoutSeconds: 900, maxParallel: 4, retryMaxAttempts: 1, securityPolicy: 'strict' },
  runs: [
    run('r1', 'claude', 'COMPLETED', HOSTILE + code),
    run('r2', 'codex', 'RUNNING', 'Streaming answer…'),
    run('r3', 'copilot', 'FAILED', '', { error: 'GitHub Copilot CLI is not signed in.' }),
    run('r4', 'pi', 'COMPLETED', 'Another answer'),
    run('r5', 'grok', 'COMPLETED', 'A fifth answer'),
  ].slice(0, n),
  judgements: [],
  errors: [],
});

const blockedInline = { n: 0 };
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' - ' + detail : ''));
};

// Chrome is started directly and driven over a debugging port. Playwright's own launcher uses a pipe that crashes
// Chrome in some Windows environments. The port is bound to loopback only.
const profile = mkdtempSync(join(tmpdir(), 'acs-ui-'));
const port = 9400 + Math.floor(Math.random() * 400);
spawn(chrome, ['--headless=new', '--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: 'ignore', windowsHide: true }).unref();
let browser;
for (let i = 0; i < 40 && !browser; i++) {
  await new Promise((r) => setTimeout(r, 500));
  browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { timeout: 8000 }).catch(() => undefined);
}
if (!browser) throw new Error('Could not connect to Chrome on port ' + port);
async function shutdown() {
  try {
    const s = await browser.newBrowserCDPSession();
    await s.send('Browser.close');
  } catch {
    /* already closed */
  }
  await new Promise((r) => setTimeout(r, 800));
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch {
    /* profile still locked: harmless temp folder */
  }
}
async function open(width, height, vars) {
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: vars === LIGHT ? 'light' : 'dark' });
  const page = await ctx.newPage();
  const problems = [];
  page.on('console', (m) => {
    if (!['error', 'warning'].includes(m.type())) return;
    // The hostile Markdown fixture contains inline event handlers. The sanitiser removes them; Chrome still reports the
    // CSP block while DOMPurify parses them in its inert document. Those reports are counted separately.
    if (/inline event handler violates/.test(m.text())) blockedInline.n++;
    else problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  const sent = [];
  await page.exposeFunction('__harnessPost', (m) => {
    sent.push(m);
  });
  await page.goto(url);
  await page.evaluate((v) => {
    for (const [k, val] of Object.entries(v)) document.documentElement.style.setProperty(k, val);
  }, vars);
  const post = (m) => page.evaluate((x) => window.postMessage(x, '*'), m);
  await page.waitForFunction(() => document.querySelector('#root')?.children.length > 0);
  await post({
    type: 'init',
    payload: {
      providers,
      sessions: [
        {
          id: 'demo-session',
          title: 'Refactor the importer',
          createdAt: new Date().toISOString(),
          updatedAt: '',
          mode: 'compare',
          agents: ['claude', 'codex'],
          statuses: { claude: 'COMPLETED', codex: 'RUNNING' },
          promptPreview: 'Refactor the importer',
          interrupted: false,
        },
      ],
      library: [{ id: 'b1', title: 'Code review', category: 'Review', tags: ['review'], body: 'Review {{currentFile}}', favorite: true, builtin: true, updatedAt: '' }],
      settings,
      workspace: { name: 'demo', trusted: true, hasFolder: true },
      variables: { currentFile: 'src/a.ts', selectedText: '', language: 'typescript', gitBranch: 'main', workspaceName: 'demo' },
    },
  });
  await page.waitForSelector('[role=tab]');
  return { page, ctx, post, sent, problems };
}
const overflow = (page) =>
  page.evaluate(() => {
    const p = document.querySelector('.page');
    return { sw: p.scrollWidth, cw: p.clientWidth, doc: document.documentElement.scrollWidth, win: window.innerWidth };
  });

// 1. wide dark: tabs, session render, XSS, layouts
{
  const { page, ctx, post, sent, problems } = await open(1500, 1000, DARK);
  const tabs = await page.locator('[role=tab]').allTextContents();
  check('seven pages in the tab bar', tabs.length === 7, tabs.join(', '));
  check('the page announces ready agents', (await page.locator('.topbar').innerText()).includes('2 of 4 agents ready, 1 sign-in unverified'));
  check(
    'an agent whose sign-in cannot be checked is labelled and not shown as ready',
    (await page.locator('label', { hasText: 'PI Agent' }).innerText()).includes('sign-in unverified') && (await page.locator('label', { hasText: 'PI Agent' }).locator('.dot.ok').count()) === 0,
  );
  await page.fill('textarea[aria-label="Shared prompt"]', 'Refactor {{currentFile}} please');
  await page.waitForTimeout(700);
  check(
    'webview asked the host for a preview',
    sent.some((m) => m.type === 'previewPrompt'),
  );
  await post({ type: 'session', session: session(4) });
  await page.waitForSelector('[data-testid=agent-claude]');
  check('four agent panels', (await page.locator('.agent').count()) === 4);
  const modelSel = page.locator('select[aria-label="Model for Claude Code"]');
  check(
    'model list is a drop-down for agents whose CLI lists models',
    (await modelSel.count()) === 1 && (await modelSel.locator('option').allTextContents()).join('|') === 'CLI default|fable|opus|sonnet|Other…',
  );
  await modelSel.selectOption('opus');
  await modelSel.selectOption('__other');
  check('"Other…" reveals a text box for any model name', (await page.locator('input[aria-label="Model for Claude Code (type a name)"]').count()) === 1);
  check('agents whose CLI cannot list models keep a text box', (await page.locator('input[aria-label="Model for OpenAI Codex (type a name)"]').count()) === 1);
  await modelSel.selectOption('');
  check('markdown heading rendered', (await page.locator('[data-testid=agent-claude] .md h2').count()) === 1);
  check(
    'code block highlighted with copy button',
    (await page.locator('[data-testid=agent-claude] .codeblock .hljs').count()) === 1 && (await page.locator('[data-testid=agent-claude] button[data-copy]').count()) === 1,
  );
  check('hostile markdown did not run (CSP and sanitiser)', (await page.evaluate(() => window.__xss)) === undefined);
  check('no clickable links in agent text', (await page.locator('[data-testid=agent-claude] a[href]').count()) === 0);
  check('failed agent shows its error', (await page.locator('[data-testid=agent-copilot]').innerText()).includes('not signed in'));
  check(
    'running agent shows a spinner and Cancel',
    (await page.locator('[data-testid=agent-codex] .spinner').count()) > 0 && (await page.locator('[data-testid=agent-codex] button', { hasText: 'Cancel' }).count()) === 1,
  );
  await post({ type: 'runPatch', sessionId: 'demo-session', runId: 'r2', patch: {}, textDelta: ' more text' });
  await page.waitForFunction(() => document.querySelector('[data-testid=agent-codex]')?.textContent?.includes('more text'));
  check('streaming delta appended', true);
  for (const layout of ['two', 'three', 'four', 'grid', 'stacked', 'focus']) {
    await page.selectOption('select[aria-label=Layout]', layout);
    await page.waitForTimeout(80);
    const o = await overflow(page);
    const visible = await page.locator('.agent:visible').count();
    check('layout ' + layout + ' renders without page overflow', o.doc <= o.win + 1 && (layout === 'focus' ? visible === 1 : visible === 4), JSON.stringify(o) + ' panels=' + visible);
  }
  check(
    'layout choice was persisted through the host',
    sent.some((m) => m.type === 'updateSetting' && m.key === 'ui.layout'),
  );
  // Four agents on a wide page: one row of equal picker tiles, a 2 x 2 grid of answers (the default), or four columns on request.
  const rects = (sel) =>
    page
      .locator(sel)
      .evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ top: Math.round(r.top), left: Math.round(r.left), w: Math.round(r.width), h: Math.round(r.height) })));
  const tiles = await rects('.agentpick.tiles label');
  check(
    'wide: the four agent tiles share one row and have equal widths',
    tiles.length === 4 && tiles.every((t) => Math.abs(t.top - tiles[0].top) <= 1 && Math.abs(t.w - tiles[0].w) <= 2),
    JSON.stringify(tiles),
  );
  await page.selectOption('select[aria-label=Layout]', 'grid');
  await page.waitForTimeout(80);
  const g = await rects('.agent');
  check(
    'wide: grid layout shows four answers as 2 x 2 with equal sizes',
    g.length === 4 && Math.abs(g[0].top - g[1].top) <= 1 && Math.abs(g[2].top - g[3].top) <= 1 && g[2].top > g[0].top + 50 && Math.abs(g[0].w - g[1].w) <= 2 && Math.abs(g[0].left - g[2].left) <= 1,
    JSON.stringify(g),
  );
  await page.screenshot({ path: join(shots, 'compare-dark-wide.png') });
  await page.selectOption('select[aria-label=Layout]', 'four');
  await page.waitForTimeout(80);
  const f4 = await rects('.agent');
  check('wide: four-column layout puts all four answers in one row', f4.length === 4 && f4.every((r) => Math.abs(r.top - f4[0].top) <= 1), JSON.stringify(f4));
  await page.screenshot({ path: join(shots, 'compare-dark-four-columns.png') });
  await page.selectOption('select[aria-label=Layout]', 'grid');
  // keyboard: arrow keys move between tabs
  await page.locator('[role=tab][aria-selected=true]').focus();
  await page.keyboard.press('ArrowRight');
  check('arrow key moves to the next page', (await page.locator('[role=tab][aria-selected=true]').innerText()) === 'Sessions');
  for (const [name, selector] of [
    ['Sessions', 'table.data'],
    ['Review', 'section[aria-label=Rubric]'],
    ['Worktrees', 'h2'],
    ['Agents', '[data-testid=provider-claude]'],
    ['Prompt Library', 'article'],
    ['Settings', 'section[aria-label=Security]'],
  ]) {
    await page.locator('[role=tab]', { hasText: name }).click();
    await page.waitForSelector(selector, { timeout: 3000 });
    const o = await overflow(page);
    check('page ' + name + ' renders', true);
    check('page ' + name + ' fits width', o.doc <= o.win + 1, JSON.stringify(o));
    if (name === 'Review') {
      check('rubric weights total shown', (await page.locator('section[aria-label=Rubric]').innerText()).includes('Weights total 100'));
      await page.screenshot({ path: join(shots, 'review-dark.png') });
    }
    if (name === 'Agents') {
      const cards = await page.locator('[data-testid^=provider-]').evaluateAll((els) =>
        els.map((e) => ({
          top: Math.round(e.getBoundingClientRect().top),
          h: Math.round(e.getBoundingClientRect().height),
          actionsBottom: Math.round(e.querySelector('.actions').getBoundingClientRect().bottom),
          w: Math.round(e.getBoundingClientRect().width),
        })),
      );
      check(
        'wide: four agent cards in one row, same size, buttons aligned at the bottom',
        cards.length === 4 &&
          cards.every((c) => Math.abs(c.top - cards[0].top) <= 1 && Math.abs(c.h - cards[0].h) <= 1 && Math.abs(c.actionsBottom - cards[0].actionsBottom) <= 1 && Math.abs(c.w - cards[0].w) <= 2),
        JSON.stringify(cards),
      );
      await page.screenshot({ path: join(shots, 'agents-dark.png') });
    }
  }
  check(
    'rubric invalid when weights do not total 100',
    await (async () => {
      await page.locator('[role=tab]', { hasText: 'Review' }).click();
      await page.locator('input[aria-label^="Weight of Maintainability"]').fill('30');
      return (await page.locator('.badge.bad').count()) === 1 && (await page.locator('button', { hasText: 'Run AI Judge' }).isDisabled());
    })(),
  );
  check('no console errors or CSP violations (other than the expected, blocked inline handlers of the hostile fixture)', problems.length === 0, problems.join(' | '));
  check('hostile inline handlers were blocked by CSP, never run', blockedInline.n > 0 && (await page.evaluate(() => window.__xss)) === undefined, 'reports=' + blockedInline.n);
  await ctx.close();
}

// 2. light theme
{
  const { page, ctx, post, problems } = await open(1300, 900, LIGHT);
  await post({ type: 'session', session: session(3) });
  await page.waitForSelector('[data-testid=agent-claude]');
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  check('light theme background applied', bg === 'rgb(255, 255, 255)', bg);
  await page.screenshot({ path: join(shots, 'compare-light-wide.png') });
  check('light theme without console errors', problems.length === 0, problems.join(' | '));
  await ctx.close();
}

// 3. narrow widths
for (const w of [700, 420]) {
  const { page, ctx, post, problems } = await open(w, 900, DARK);
  await post({ type: 'session', session: session(3) });
  await page.waitForSelector('[data-testid=agent-claude]');
  const o = await overflow(page);
  check('narrow ' + w + 'px: no horizontal page overflow', o.doc <= o.win + 1, JSON.stringify(o));
  const boxes = await page.locator('.agent').evaluateAll((els) => els.map((e) => e.getBoundingClientRect()));
  check('narrow ' + w + 'px: panels stack vertically', boxes.length === 3 && boxes[1].top >= boxes[0].bottom - 1, boxes.map((b) => Math.round(b.top)).join(','));
  await page.screenshot({ path: join(shots, 'compare-dark-' + w + '.png') });
  check('narrow ' + w + 'px: no console errors', problems.length === 0, problems.join(' | '));
  await ctx.close();
}

// 4. four agents at medium and narrow widths: 2 x 2, then one column
for (const [w, cols, answerCols] of [
  [1000, 2, 2],
  [700, 2, 1],
  [520, 1, 1],
]) {
  const { page, ctx, post, problems } = await open(w, 1000, DARK);
  await post({ type: 'session', session: session(4) });
  await page.waitForSelector('[data-testid=agent-claude]');
  const tops = async (sel) => [...new Set((await page.locator(sel).evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)))).map((t) => Math.round(t / 2)))].length;
  const expectRows = 4 / cols;
  check(w + 'px: the four agent tiles form ' + cols + ' column(s)', (await tops('.agentpick.tiles label')) === expectRows, 'rows=' + (await tops('.agentpick.tiles label')));
  check(w + 'px: the four answers form ' + answerCols + ' column(s)', (await tops('.agent')) === 4 / answerCols, 'rows=' + (await tops('.agent')));
  await page.locator('[role=tab]', { hasText: 'Agents' }).click();
  await page.waitForSelector('[data-testid=provider-claude]');
  check(w + 'px: the four agent cards form ' + cols + ' column(s)', (await tops('[data-testid^=provider-]')) === expectRows, 'rows=' + (await tops('[data-testid^=provider-]')));
  check(w + 'px: no horizontal page overflow on the Agents page', (await overflow(page)).doc <= w + 1);
  await page.screenshot({ path: join(shots, 'agents-dark-' + w + '.png') });
  check(w + 'px: no console errors', problems.length === 0, problems.join(' | '));
  await ctx.close();
}

// 4b. a fifth agent (Grok CLI): tiles and cards go to three columns, or one row of five on a very wide page
for (const [w, cols, answerCols] of [
  [1500, 5, 3],
  [1200, 3, 2],
  [700, 2, 1],
  [520, 1, 1],
]) {
  const { page, ctx, post, problems } = await open(w, 1000, DARK);
  await post({ type: 'providers', providers: [...providers, prov('grok', 'Grok CLI')] });
  await post({ type: 'session', session: session(5) });
  await page.waitForSelector('[data-testid=agent-claude]');
  await page.waitForFunction(() => document.querySelectorAll('.agentpick.tiles label').length === 5);
  const rowsOf = async (sel) => [...new Set((await page.locator(sel).evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)))).map((t) => Math.round(t / 2)))].length;
  const rows = Math.ceil(5 / cols);
  check(
    w + 'px, five agents: the tiles form ' + cols + ' column(s)',
    (await rowsOf('.agentpick.tiles label')) === rows,
    'rows=' +
      (await rowsOf('.agentpick.tiles label')) +
      ' page=' +
      (await page
        .locator('.page')
        .first()
        .evaluate((e) => Math.round(e.getBoundingClientRect().width))),
  );
  check(w + 'px, five agents: the answers form ' + answerCols + ' column(s)', (await rowsOf('.agent')) === Math.ceil(5 / answerCols), 'rows=' + (await rowsOf('.agent')));
  await page.locator('[role=tab]', { hasText: 'Agents' }).click();
  await page.waitForSelector('[data-testid=provider-grok]');
  check(w + 'px, five agents: the agent cards form ' + cols + ' column(s)', (await rowsOf('[data-testid^=provider-]')) === rows, 'rows=' + (await rowsOf('[data-testid^=provider-]')));
  check(w + 'px, five agents: no horizontal page overflow', (await overflow(page)).doc <= w + 1);
  if (w === 1500) await page.screenshot({ path: join(shots, 'agents-dark-five.png') });
  check(w + 'px, five agents: no console errors', problems.length === 0, problems.join(' | '));
  await ctx.close();
}

// 5. an agent that is not installed stays selectable-looking but clearly marked, with an install button
{
  const { page, ctx, post, problems } = await open(1300, 900, DARK);
  await post({
    type: 'providers',
    providers: providers.map((p) =>
      p.id === 'pi' ? { ...p, installed: false, version: undefined, executablePath: undefined, health: { state: 'missing', message: 'PI is not installed.', checkedAt: '' } } : p,
    ),
  });
  await page.waitForFunction(() => document.querySelector('.agentpick')?.textContent?.includes('(not installed)'));
  check('a missing agent is marked "(not installed)" in the picker', (await page.locator('.agentpick.tiles label', { hasText: 'PI Agent' }).innerText()).includes('(not installed)'));
  await page.locator('[role=tab]', { hasText: 'Agents' }).click();
  check('a missing agent offers "How to install"', (await page.locator('[data-testid=provider-pi] button', { hasText: 'How to install' }).count()) === 1);
  check('a missing agent cannot be tested', await page.locator('[data-testid=provider-pi] button', { hasText: 'Test connection' }).isDisabled());
  check('not-installed state: no console errors', problems.length === 0, problems.join(' | '));
  await ctx.close();
}

await shutdown();
server.close();
const failed = results.filter((r) => !r.ok);
console.log('\n' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed');
process.exit(failed.length ? 1 : 0);
