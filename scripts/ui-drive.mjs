// Drives a real, throw-away VS Code window like a person would (keyboard and mouse) and checks what is on screen.
// VS Code is an Electron app, so it is started with a remote-debugging port and Playwright connects to it over CDP.
// It uses its own user-data and extensions folders: your own VS Code window is never touched.
import { chromium } from 'playwright-core';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fromArg = process.argv.find((a) => a.startsWith('--from='));
const extRoot = fromArg ? fromArg.slice('--from='.length) : root;
const shotDir = process.argv.find((a) => a.startsWith('--shots='))?.slice('--shots='.length);
const exe = [process.env.VSCODE_EXE, join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Microsoft VS Code', 'Code.exe'), 'C:\\Program Files\\Microsoft VS Code\\Code.exe'].find(
  (p) => p && existsSync(p),
);
if (!exe) throw new Error('VS Code executable not found. Set VSCODE_EXE.');
if (!existsSync(join(extRoot, 'dist', 'extension.js'))) throw new Error('Run "npm run build" first.');

const tmp = mkdtempSync(join(tmpdir(), 'acs-ui-'));
const userData = join(tmp, 'user-data');
const extDir = join(tmp, 'extensions');
const workspace = join(tmp, 'workspace');
for (const d of [join(userData, 'User'), extDir, workspace]) mkdirSync(d, { recursive: true });
writeFileSync(join(workspace, 'notes.md'), '# Notes\n\nThe secret word is PELICAN-UI-4242.\n');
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
    'aiCompareStudio.providers.executablePaths': { claude: join(fixtures, 'mock-claude.mjs'), codex: join(fixtures, 'mock-codex.mjs'), copilot: join(fixtures, 'mock-text.mjs') },
  }),
);

const PORT = 9300 + Math.floor(Math.random() * 500);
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
  { stdio: 'ignore', detached: false },
);
let pass = 0;
let fail = 0;
const check = (name, ok, extra = '') => {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : extra ? ' - ' + extra : ''));
  if (ok) pass++;
  else fail++;
};
const stop = () => {
  if (child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
};

let browser;
let page;
try {
  const t0 = Date.now();
  while (!browser) {
    try {
      browser = await chromium.connectOverCDP('http://127.0.0.1:' + PORT);
    } catch {
      if (Date.now() - t0 > 60000) throw new Error('VS Code did not open its debugging port');
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  const ctx = browser.contexts()[0];
  while (!page) {
    page = ctx.pages().find((p) => /workbench/.test(p.url()));
    if (!page) await new Promise((r) => setTimeout(r, 300));
    if (Date.now() - t0 > 90000) throw new Error('No VS Code workbench window found');
  }
  await page.waitForSelector('.monaco-workbench', { timeout: 60000 });
  const shot = async (name) => {
    if (shotDir) {
      mkdirSync(shotDir, { recursive: true });
      await page.screenshot({ path: join(shotDir, name + '.png') });
    }
  };
  const palette = async (text) => {
    await page.keyboard.press('F1');
    await page.waitForSelector('.quick-input-widget', { state: 'visible' });
    await page.keyboard.type(text, { delay: 5 });
    await page.waitForTimeout(500);
    await page.keyboard.press('Enter');
  };
  const studio = async () => {
    const t1 = Date.now();
    while (Date.now() - t1 < 30000) {
      for (const f of page.frames()) {
        try {
          if (await f.getByText('Shared prompt', { exact: true }).count()) return f;
        } catch {
          /* frame is navigating */
        }
      }
      await page.waitForTimeout(300);
    }
    return undefined;
  };

  await page.waitForTimeout(2500); // let start-up pop-ups appear, then dismiss them
  await page.keyboard.press('Escape');
  await page.mouse.click(700, 450);
  // 1. open a file the way a user does (Quick Open), then open the studio from the command palette
  await page.keyboard.press('Control+P');
  await page.waitForSelector('.quick-input-widget', { state: 'visible' });
  await page.keyboard.type('notes.md', { delay: 5 });
  await page.waitForSelector('.quick-input-list .monaco-list-row', { timeout: 10000 });
  await page.waitForTimeout(400);
  await page.keyboard.press('Enter');
  await page.waitForSelector('.tab:has-text("notes.md")', { timeout: 20000 });
  check('notes.md opens in an editor tab', true);
  await palette('AI Compare: Open Studio');
  const f = await studio();
  check('the studio opens and shows the Compare page', !!f);
  if (!f) throw new Error('studio not found');
  await shot('01-studio');

  // 2. click "Active editor" in the Context box (the focus is in the studio now, not in the text editor)
  await f.getByRole('button', { name: 'Active editor', exact: true }).click();
  await page.waitForTimeout(800);
  const body = await f.locator('body').innerText();
  check('"Active editor" attaches notes.md while the studio has focus', /notes\.md/.test(body) && !/No text file is open/.test(body), body.slice(0, 300));
  await shot('02-attached');

  // 3. show what will be sent: the attached text must be there
  await f.getByRole('button', { name: 'Show what will be sent' }).click();
  await page.waitForTimeout(1200);
  const preview = await f.locator('body').innerText();
  check('"Show what will be sent" lists the attached file', /notes\.md/.test(preview));
  await shot('03-preview');

  // 4. a real run: type a prompt, press Run All, approve the data-sharing dialog, wait for both mock agents
  await f.getByRole('button', { name: 'Hide what will be sent' }).click();
  await f.locator('textarea').first().fill('Say pong');
  await f.getByRole('button', { name: 'Run All', exact: true }).click();
  const dialog = page.locator('.monaco-dialog-box');
  await dialog.waitFor({ state: 'visible', timeout: 15000 });
  const dialogText = await dialog.innerText();
  check('a confirmation dialog names where the data goes before anything is sent', /Claude|Anthropic|OpenAI/i.test(dialogText), dialogText.slice(0, 200));
  await shot('04-dialog');
  await dialog.getByRole('button').first().click();
  const t2 = Date.now();
  let text = '';
  while (Date.now() - t2 < 60000) {
    text = await f.locator('body').innerText();
    if ((text.match(/Completed/g) ?? []).length >= 2) break;
    await page.waitForTimeout(500);
  }
  check('both agents complete and show their answer', (text.match(/Completed/g) ?? []).length >= 2 && (text.match(/pong/g) ?? []).length >= 2, text.slice(-400));
  await shot('05-run');
} catch (e) {
  console.error(String(e?.stack ?? e));
  fail++;
  if (shotDir && page) {
    mkdirSync(shotDir, { recursive: true });
    await page.screenshot({ path: join(shotDir, 'failure.png') }).catch(() => undefined);
  }
} finally {
  try {
    await browser?.close();
  } catch {
    /* ignore */
  }
  stop();
  await new Promise((r) => setTimeout(r, 1500));
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* folder still locked: harmless */
  }
}
console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
