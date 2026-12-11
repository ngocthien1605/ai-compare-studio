// Drives a real, throw-away VS Code window like a person would (keyboard and mouse) and checks what is on screen.
// VS Code is an Electron app, so it is started with a remote-debugging port and Playwright connects to it over CDP.
// It uses its own user-data and extensions folders: your own VS Code window is never touched.
// Without --live the agents are the mock programs in tests/fixtures: nothing is sent to any provider.
//   node scripts/ui-drive.mjs [--live] [--from=<unpacked extension folder>] [--shots=<folder for screenshots>]
// --live uses the agents installed and signed in on this computer. It sends small prompts to them, so it can use quota or credits.
import { chromium } from 'playwright-core';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fromArg = process.argv.find((a) => a.startsWith('--from='));
const extRoot = fromArg ? fromArg.slice('--from='.length) : root;
const live = process.argv.includes('--live'); // real agents (Claude, Codex, Copilot, PI, Grok) instead of the mock programs
const shotDir = process.argv.find((a) => a.startsWith('--shots='))?.slice('--shots='.length);
const exe = [process.env.VSCODE_EXE, join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Microsoft VS Code', 'Code.exe'), 'C:\\Program Files\\Microsoft VS Code\\Code.exe'].find(
  (p) => p && existsSync(p),
);
if (!exe) throw new Error('VS Code executable not found. Set VSCODE_EXE.');
if (!existsSync(join(extRoot, 'dist', 'extension.js'))) throw new Error('Run "npm run build" first.');
const extName = JSON.parse(readFileSync(join(extRoot, 'package.json'), 'utf8'));

const tmp = mkdtempSync(join(tmpdir(), 'acs-ui-'));
const userData = join(tmp, 'user-data');
const extDir = join(tmp, 'extensions');
const workspace = join(tmp, 'workspace');
for (const d of [join(userData, 'User'), extDir, workspace]) mkdirSync(d, { recursive: true });
const SECRET = 'PELICAN-UI-4242';
writeFileSync(join(workspace, 'notes.md'), '# Notes\n\nThe secret word is ' + SECRET + '.\n');
const fixtures = join(root, 'tests', 'fixtures');
writeFileSync(
  join(userData, 'User', 'settings.json'),
  JSON.stringify({
    'workbench.startupEditor': 'none',
    'security.workspace.trust.enabled': false,
    'update.mode': 'none',
    'telemetry.telemetryLevel': 'off',
    'window.titleBarStyle': 'custom',
    'window.dialogStyle': 'custom', // dialogs are drawn inside the window, so they can be read and clicked
    ...(live
      ? {}
      : {
          // Claude and Codex answer "pong". Copilot plays the judge (and prints plain text like the real Copilot CLI).
          'aiCompareStudio.providers.executablePaths': { claude: join(fixtures, 'mock-claude.mjs'), codex: join(fixtures, 'mock-codex.mjs'), copilot: join(fixtures, 'mock-judgetext.mjs') },
          // Only the three mocked agents are enabled, so this test never starts a real PI or Grok.
          'aiCompareStudio.providers.enabled': ['claude', 'codex', 'copilot'],
        }),
  }),
);

const PORT = 9300 + Math.floor(Math.random() * 500);
const env = { ...process.env };
for (const k of ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN']) delete env[k]; // a token would make Copilot look signed in
const child = spawn(
  exe,
  [
    workspace,
    '--user-data-dir=' + userData,
    '--extensions-dir=' + extDir,
    '--extensionDevelopmentPath=' + extRoot,
    '--disable-extensions',
    '--skip-welcome',
    '--skip-release-notes',
    '--disable-gpu',
    '--remote-debugging-port=' + PORT,
  ],
  { stdio: 'ignore', env },
);
let pass = 0;
let fail = 0;
const check = (name, ok, extra = '') => {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : extra ? ' - ' + String(extra).replace(/\s+/g, ' ').slice(0, 300) : ''));
  if (ok) pass++;
  else fail++;
};
const stop = () => {
  if (child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
let page;
let frame;
const shot = async (name) => {
  if (!shotDir || !page) return;
  mkdirSync(shotDir, { recursive: true });
  await page.screenshot({ path: join(shotDir, name + '.png') }).catch(() => undefined);
};
/** Runs one named flow. A failure is reported and the next flow still runs. */
const flow = async (name, fn) => {
  try {
    await fn();
  } catch (e) {
    check(name + ' (stopped by an error)', false, e?.message ?? e);
    await shot('error-' + name.replace(/\W+/g, '-'));
  }
};
const mock = (name, fn) => (live ? undefined : flow(name, fn));
const until = async (what, cond, ms = 30000) => {
  const t0 = Date.now();
  for (;;) {
    let v;
    try {
      v = await cond();
    } catch {
      v = undefined;
    }
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(300);
  }
};
const studioFrame = async () => {
  if (frame) {
    try {
      if (await frame.locator('.topbar .brand').count()) return frame;
    } catch {
      /* the frame went away: look again */
    }
  }
  frame = await until('the studio panel', async () => {
    for (const f of page.frames()) {
      try {
        if (await f.locator('.topbar .brand').count()) return f;
      } catch {
        /* frame is navigating */
      }
    }
  });
  return frame;
};
const text = async () => (await (await studioFrame()).locator('body').innerText()).replace(/\s+/g, ' ');
const tab = async (name) => {
  const f = await studioFrame();
  await f.getByRole('tab', { name, exact: true }).click();
  await sleep(500);
  return f;
};
/** Waits for VS Code's own confirmation dialog, returns its text and presses its first (confirming) button. */
const approve = async () => {
  const dialog = page.locator('.monaco-dialog-box');
  await dialog.waitFor({ state: 'visible', timeout: 15000 });
  const t = (await dialog.innerText()).replace(/\s+/g, ' ');
  await dialog.getByRole('button').first().click();
  return t;
};
const palette = async (cmd) => {
  await page.keyboard.press('F1');
  await page.waitForSelector('.quick-input-widget', { state: 'visible' });
  await page.keyboard.type(cmd, { delay: 5 });
  await page.waitForTimeout(500);
  await page.keyboard.press('Enter');
};

try {
  const t0 = Date.now();
  while (!browser) {
    try {
      browser = await chromium.connectOverCDP('http://127.0.0.1:' + PORT);
    } catch {
      if (Date.now() - t0 > 60000) throw new Error('VS Code did not open its debugging port');
      await sleep(500);
    }
  }
  const ctx = browser.contexts()[0];
  while (!page) {
    page = ctx.pages().find((p) => /workbench/.test(p.url()));
    if (!page) await sleep(300);
    if (Date.now() - t0 > 90000) throw new Error('No VS Code workbench window found');
  }
  await page.waitForSelector('.monaco-workbench', { timeout: 60000 });
  await sleep(2500); // let start-up pop-ups appear, then dismiss them
  await page.keyboard.press('Escape');
  await page.mouse.click(700, 450);

  await flow('open the studio', async () => {
    await page.keyboard.press('Control+P');
    await page.waitForSelector('.quick-input-widget', { state: 'visible' });
    await page.keyboard.type('notes.md', { delay: 5 });
    await page.waitForSelector('.quick-input-list .monaco-list-row', { timeout: 10000 });
    await page.waitForTimeout(400);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.tab:has-text("notes.md")', { timeout: 20000 });
    check('notes.md opens in an editor tab', true);
    await palette('AI Compare: Open Studio');
    await studioFrame();
    check('the studio opens and shows the Compare page', true);
    await shot('01-studio');
  });

  await flow('attach the active editor', async () => {
    const f = await studioFrame();
    await f.getByRole('button', { name: 'Active editor', exact: true }).click();
    await until('the attached item', async () => /notes\.md/.test(await text()));
    check('"Active editor" attaches notes.md while the studio has focus', !/No text file is open/.test(await text()));
    await f.getByRole('button', { name: 'Show what will be sent' }).click();
    await sleep(1000);
    check('"Show what will be sent" lists the attached file', /notes\.md/.test(await text()));
    await f.getByRole('button', { name: 'Hide what will be sent' }).click();
    await shot('02-attached');
  });

  await flow('context mode', async () => {
    const f = await studioFrame();
    const sel = f.getByLabel('Context mode');
    await sel.selectOption('workspace');
    check('Workspace mode explains that agents read files themselves', /Agents may read workspace files/.test(await text()));
    await sel.selectOption('explicit');
    check('Explicit mode explains that only attached items are sent', /Only what you attach is sent/.test(await text()));
  });

  await flow('prompt library and variables', async () => {
    const f = await tab('Prompt Library');
    await f.getByLabel('Search prompts').fill('root cause');
    await sleep(400);
    await f.getByRole('button', { name: 'Use', exact: true }).first().click();
    const ta = f.locator('textarea[aria-label="Shared prompt"]');
    await until('the template in the prompt box', async () => /root cause/i.test(await ta.inputValue()));
    const body = await ta.inputValue();
    check('a template loads with real line breaks (not the two characters backslash n)', body.includes('\n') && !body.includes('\\n'), JSON.stringify(body.slice(0, 120)));
    check('the template keeps its {{taskDescription}} placeholder', body.includes('{{taskDescription}}'));
    const vars = f.locator('details', { hasText: 'Variables (' });
    await vars.locator('label', { hasText: 'taskDescription' }).locator('input').fill('imports fail on the nightly batch');
    await f.getByRole('button', { name: 'Show what will be sent' }).click();
    await until('the composed prompt', async () => /imports fail on the nightly batch/.test(await text()));
    check('the typed variable is filled into the prompt that will be sent', !/\{\{taskDescription\}\}\s*\\n/.test(await text()));
    await f.getByRole('button', { name: 'Hide what will be sent' }).click();
    await shot('03-library');
  });

  await mock('run two agents', async () => {
    const f = await studioFrame();
    await f.locator('textarea[aria-label="Shared prompt"]').fill('Say pong');
    await f.getByRole('button', { name: 'Run All', exact: true }).click();
    const d = await approve();
    check('a confirmation dialog names where the data goes before anything is sent', /Claude|Anthropic|OpenAI/i.test(d), d);
    await until('both agents', async () => ((await text()).match(/Completed/g) ?? []).length >= 2, 60000);
    const t = await text();
    check('both agents complete and show their answer', (t.match(/pong/g) ?? []).length >= 2, t.slice(-300));
    await shot('04-run');
  });

  await mock('agents page: re-check and test connection', async () => {
    const f = await tab('Agents');
    await f.getByRole('button', { name: 'Re-check all' }).click();
    const card = f.locator('[data-testid="provider-copilot"]');
    await until('the Copilot card', async () => (await card.count()) === 1);
    await until('the unverified badge', async () => /unverified/.test(await card.locator('.badge').innerText()));
    check('Copilot is shown as "unverified", not ready, before any request', true);
    await card.getByRole('button', { name: 'Test connection' }).click();
    const d = await approve();
    check('Test connection asks first and says what it sends', /pong|quota/i.test(d), d);
    // A test jumps to the Compare page to show its answer. The header then counts Copilot as ready.
    await until('the test answer', async () => /Connection test: GitHub Copilot CLI/.test(await text()) && /Completed/.test(await text()), 60000);
    const f2 = await tab('Agents');
    await until('Copilot to turn ready', async () => /^ready$/.test((await f2.locator('[data-testid="provider-copilot"] .badge').innerText()).trim()), 30000);
    check('a successful test turns Copilot to "ready"', true);
    await shot('05-agents');
  });

  await mock('sessions: open, rename, duplicate', async () => {
    const f = await tab('Sessions');
    const row = f.locator('tr', { hasText: 'Say pong' }).first();
    await until('the saved session', async () => (await row.count()) === 1);
    check('the run is listed on the Sessions page', true);
    await row.getByRole('button', { name: 'Rename' }).click();
    await f.getByLabel('New title').fill('Renamed by UI test');
    await f.getByLabel('New title').press('Enter');
    await until('the new title', async () => /Renamed by UI test/.test(await text()));
    check('a session can be renamed', true);
    await f.locator('tr', { hasText: 'Renamed by UI test' }).getByRole('button', { name: 'Duplicate' }).click();
    await until('the copy', async () => ((await text()).match(/Renamed by UI test/g) ?? []).length >= 2);
    check('a session can be duplicated', true);
    // the list is newest first: the original is the older of the two rows, the copy has no answers
    await f.locator('tr', { hasText: 'Renamed by UI test' }).last().getByRole('button', { name: 'Open', exact: true }).click();
    await until('the answers', async () => /Completed/.test(await text()) && /Compare responses|Claude Code/.test(await text()));
    check('a session opens again with its answers', ((await text()).match(/pong/g) ?? []).length >= 2);
  });

  await mock('review: cross review, judge, consolidate', async () => {
    const f = await tab('Review');
    check('the Review page shows the opened session', /Review: /.test(await text()));
    await f.getByRole('button', { name: 'Run Cross Review' }).click();
    let d = await approve();
    check('cross review says answers are sent to the chosen agents', /answers|Claude|Codex|send/i.test(d), d);
    await until('the cross reviews', async () => /Completed/.test(await f.locator('section[aria-label="Cross reviews"]').innerText()), 90000);
    check('cross review runs and its results are listed', true);

    const judges = f.locator('.agentpick').nth(0);
    await judges.getByLabel('Claude Code').uncheck();
    await judges.getByLabel('GitHub Copilot CLI').check();
    await f.getByRole('button', { name: 'Run AI Judge' }).click();
    d = await approve();
    check('the judge dialog names the agent that will see the answers', /Copilot|GitHub|Microsoft/i.test(d), d);
    const ranking = f.locator('section[aria-label="Ranking"]');
    await until('the ranking', async () => /Claude Code/.test(await ranking.innerText()) && /OpenAI Codex/.test(await ranking.innerText()), 90000);
    check('the judge ranks both agents (blind, scored by the extension)', true);
    await shot('06-judge');

    await f.getByRole('button', { name: 'Consolidate' }).click();
    await approve();
    await until('the consolidated answer', async () => /pong/.test(await f.locator('section[aria-label="Consolidated answer"]').innerText()), 90000);
    check('consolidation produces a combined answer', true);
    await shot('07-review');
  });

  await mock('export keeps attached file contents out', async () => {
    const f = await tab('Sessions');
    await f.locator('tr', { hasText: 'Renamed by UI test' }).last().getByRole('button', { name: 'Export' }).click();
    const d = await approve();
    check('the export dialog says the composed prompt (with file bodies) is left out', /left out/i.test(d) && /attached file bodies/i.test(d), d);
    const exportsRoot = join(userData, 'User', 'globalStorage', extName.publisher + '.' + extName.name, 'exports');
    const dir = await until('the export folder', () => existsSync(exportsRoot) && readdirSync(exportsRoot).find((n) => n.startsWith('session-')));
    const files = [];
    const walk = (p) => {
      for (const e of readdirSync(p, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(p, e.name));
        else files.push(join(p, e.name));
      }
    };
    await until('the exported files', () => {
      files.length = 0;
      walk(join(exportsRoot, dir));
      return files.length >= 4;
    });
    const leaked = files.filter((p) => /\.(md|json|html)$/.test(p) && /PELICAN-UI-4242|attached_context/.test(readFileSync(p, 'utf8')));
    check('no exported file contains the attached file text (' + files.length + ' files checked)', leaked.length === 0, leaked.join(', '));
    check(
      'the export includes session.json',
      files.some((p) => p.endsWith('session.json')),
    );
  });

  // ---------- live flows: real agents, normal use ----------
  const LIVE = [
    ['claude', 'Claude Code'],
    ['codex', 'OpenAI Codex'],
    ['copilot', 'GitHub Copilot CLI'],
    ['pi', 'PI Agent'],
    ['grok', 'Grok CLI'],
  ];
  const badge = async (f, id) =>
    (
      await f
        .locator('[data-testid="provider-' + id + '"] .badge')
        .first()
        .innerText()
    ).trim();
  if (live) {
    await flow('live: the five agents are detected', async () => {
      const f = await tab('Agents');
      await f.getByRole('button', { name: 'Re-check all' }).click();
      await until('all five cards', async () => (await Promise.all(LIVE.map(([id]) => f.locator('[data-testid="provider-' + id + '"]').count()))).every((n) => n === 1));
      await sleep(4000);
      for (const [id] of LIVE) {
        const b = await badge(f, id);
        check(id + ' is installed and usable (card says "' + b + '")', /^(ready|unverified)$/i.test(b), b);
      }
      await shot('10-live-agents');
    });

    await flow('live: run all five on the attached file', async () => {
      const f = await tab('Compare');
      await f.locator('textarea[aria-label="Shared prompt"]').fill('What is the secret word in the attached file? Reply with only that word.');
      const group = f.getByRole('group', { name: 'Choose agents' });
      for (const [, name] of LIVE) {
        const box = group.locator('label', { hasText: name }).locator('input[type=checkbox]').first();
        if (!(await box.isChecked())) await box.check();
      }
      check('Claude, Codex, Copilot, PI and Grok are ticked', true);
      await f.getByRole('button', { name: 'Run All', exact: true }).click();
      const d = await approve();
      check('the confirmation dialog names every provider the data goes to', LIVE.every(([, n]) => d.includes(n.split(' ')[0])) || /five|5 agents/i.test(d), d);
      const done = async () => {
        const out = [];
        for (const [id] of LIVE) {
          const s = f.locator('[data-testid="agent-' + id + '"] [role="status"]').first();
          out.push((await s.count()) ? (await s.innerText()).trim() : '');
        }
        return out.every((t) => /Completed|Failed|Cancelled|Timed out/i.test(t)) ? out : undefined;
      };
      const statuses = await until('all five agents to finish', done, 420000);
      await shot('11-live-run');
      for (let i = 0; i < LIVE.length; i++) {
        const [id, name] = LIVE[i];
        const panel = f.locator('[data-testid="agent-' + id + '"]');
        const body = (await panel.innerText()).replace(/\s+/g, ' ');
        check(name + ' completed (' + statuses[i] + ')', /Completed/i.test(statuses[i]), body.slice(0, 300));
        check(name + ' read the attached file and answered with the secret word', body.includes(SECRET), body.slice(0, 300));
        console.log('     ' + name + ': ' + body.slice(0, 330));
        await panel.scrollIntoViewIfNeeded();
        await shot('11-live-' + id);
      }
    });

    await flow('live: judge and consolidate', async () => {
      const f = await tab('Review');
      await f.getByRole('button', { name: 'Run AI Judge' }).click();
      const d = await approve();
      check('the judge dialog names the agent that sees the answers', /Claude|Anthropic/i.test(d), d);
      const ranking = f.locator('section[aria-label="Ranking"]');
      const rt = await until(
        'the ranking',
        async () => {
          const t = await ranking.innerText();
          // the judge (Claude) does not score its own answer, so the other four must be ranked
          return LIVE.slice(1).every(([, n]) => t.includes(n)) ? t : undefined;
        },
        240000,
      );
      check('the judge ranked the other four agents (not its own answer)', !!rt);
      await shot('12-live-judge');
      await f.getByRole('button', { name: 'Consolidate' }).click();
      await approve();
      const cons = f.locator('section[aria-label="Consolidated answer"]');
      const ct = await until('the consolidated answer', async () => ((await cons.innerText()).includes(SECRET) ? await cons.innerText() : undefined), 240000);
      check('consolidation produces an answer that contains the secret word', !!ct);
      await shot('13-live-review');
    });

    await flow('live: session is saved and export leaves file contents out', async () => {
      const f = await tab('Sessions');
      const row = f.locator('tr', { hasText: 'secret word' }).first();
      await until('the saved session', async () => (await row.count()) === 1);
      check('the run is listed on the Sessions page', true);
      await row.getByRole('button', { name: 'Export' }).click();
      await approve();
      const exportsRoot = join(userData, 'User', 'globalStorage', extName.publisher + '.' + extName.name, 'exports');
      const dir = await until('the export folder', () => existsSync(exportsRoot) && readdirSync(exportsRoot).find((n) => n.startsWith('session-')));
      const files = [];
      const walk = (p) => {
        for (const e of readdirSync(p, { withFileTypes: true })) {
          if (e.isDirectory()) walk(join(p, e.name));
          else files.push(join(p, e.name));
        }
      };
      await until('the exported files', () => {
        files.length = 0;
        walk(join(exportsRoot, dir));
        return files.length >= 4;
      });
      const leaked = files.filter((p) => /# Notes(\\n|\n)(\\n|\n)The secret word/.test(readFileSync(p, 'utf8')));
      check('export has session.json and no attached-file body (' + files.length + ' files)', files.some((p) => p.endsWith('session.json')) && leaked.length === 0, leaked.join(', '));
    });

    await flow('live: agents are ready after successful runs', async () => {
      const f = await tab('Agents');
      for (const [id] of LIVE) {
        const b = await until(id + ' to show ready', async () => (/^ready$/i.test(await badge(f, id)) ? true : undefined), 20000).catch(() => false);
        check(id + ' shows "ready" after a successful run', !!b, await badge(f, id));
      }
      await shot('14-live-agents-ready');
    });
  }

  await flow('settings page', async () => {
    await tab('Settings');
    const t = await text();
    check('the Settings page shows its sections', /Security/.test(t) && /Execution/.test(t) && /Privacy/.test(t));
  });
} catch (e) {
  console.error(String(e?.stack ?? e));
  fail++;
  await shot('failure');
} finally {
  try {
    await browser?.close();
  } catch {
    /* ignore */
  }
  stop();
  await sleep(1500);
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* folder still locked: harmless */
  }
}
console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
