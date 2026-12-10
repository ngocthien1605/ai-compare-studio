// Starts a separate, throw-away VS Code (the one already installed) with this extension loaded from the working folder,
// then runs tests/e2e/suite.cjs inside it. The isolated user-data and extensions folders mean your own VS Code window,
// settings and extensions are not touched.
import { runTests } from '@vscode/test-electron';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const live = process.argv.includes('--live');
// --from=<folder> loads the extension from an unpacked, installed copy (for example one installed from the VSIX) instead of this working folder.
const fromArg = process.argv.find((a) => a.startsWith('--from='));
const extRoot = fromArg ? fromArg.slice('--from='.length) : root;
const exe = [process.env.VSCODE_EXE, join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Microsoft VS Code', 'Code.exe'), 'C:\\Program Files\\Microsoft VS Code\\Code.exe'].find(
  (p) => p && existsSync(p),
);
if (!exe) throw new Error('VS Code executable not found. Set VSCODE_EXE.');
if (!existsSync(join(extRoot, 'dist', 'extension.js')) || !existsSync(join(extRoot, 'dist', 'webview', 'index.js'))) throw new Error('Run "npm run build" first.');

const tmp = mkdtempSync(join(tmpdir(), 'acs-e2e-'));
const userData = join(tmp, 'user-data');
const extDir = join(tmp, 'extensions');
const workspace = join(tmp, 'workspace');
for (const d of [join(userData, 'User'), extDir, workspace]) mkdirSync(d, { recursive: true });
writeFileSync(join(workspace, 'hello.txt'), 'hello\\n');
const fixtures = join(root, 'tests', 'fixtures');
// Mock mode points the agent paths at the mock programs in tests/fixtures. Live mode leaves detection to the real installed tools.
const settings = {
  'workbench.startupEditor': 'none',
  'security.workspace.trust.enabled': false,
  'update.mode': 'none',
  'telemetry.telemetryLevel': 'off',
  ...(live ? {} : { 'aiCompareStudio.providers.executablePaths': { claude: join(fixtures, 'mock-claude.mjs'), codex: join(fixtures, 'mock-codex.mjs'), copilot: join(fixtures, 'mock-text.mjs') } }),
};
writeFileSync(join(userData, 'User', 'settings.json'), JSON.stringify(settings, null, 2));

let code = 0;
try {
  await runTests({
    vscodeExecutablePath: exe,
    extensionDevelopmentPath: extRoot,
    extensionTestsPath: join(root, 'tests', 'e2e', 'suite.cjs'),
    extensionTestsEnv: { ACS_E2E_MODE: live ? 'live' : 'mock' },
    launchArgs: [workspace, '--user-data-dir=' + userData, '--extensions-dir=' + extDir, '--disable-extensions', '--skip-welcome', '--skip-release-notes', '--disable-gpu'],
  });
} catch (e) {
  console.error(String(e?.message ?? e));
  code = 1;
}
try {
  rmSync(tmp, { recursive: true, force: true });
} catch {
  /* temp folder still locked: harmless */
}
process.exit(code);
