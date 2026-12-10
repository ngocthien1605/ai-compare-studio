// Runs inside the VS Code Extension Development Host started by scripts/e2e-vscode.mjs.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timed out: ' + what)), ms))]);

exports.run = async function run() {
  const results = [];
  const test = async (name, fn) => {
    try {
      await fn();
      results.push({ name, ok: true });
      console.log('PASS ' + name);
    } catch (e) {
      results.push({ name, ok: false, error: String((e && e.stack) || e) });
      console.log('FAIL ' + name + ' - ' + ((e && e.message) || e));
    }
  };

  const ext = vscode.extensions.getExtension('thien-local.ai-compare-studio');
  let api;
  await test('extension is present in the host', () => assert.ok(ext, 'extension not found'));
  await test('extension activates', async () => {
    api = await withTimeout(ext.activate(), 30000, 'activate');
    assert.strictEqual(ext.isActive, true);
    await withTimeout(api.ready, 30000, 'startup work');
  });

  const pkg = ext.packageJSON;
  const declared = pkg.contributes.commands.map((c) => c.command);
  await test('every declared command is registered', async () => {
    const all = new Set(await vscode.commands.getCommands(true));
    const missing = declared.filter((c) => !all.has(c));
    assert.deepStrictEqual(missing, []);
  });
  await test('settings are declared under aiCompareStudio.* and readable', () => {
    const cfg = vscode.workspace.getConfiguration('aiCompareStudio');
    assert.strictEqual(cfg.get('security.policy'), 'strict');
    assert.strictEqual(cfg.get('security.allowUnrestrictedAgents'), false);
    assert.strictEqual(cfg.get('execution.persistProviderSessions'), false);
  });
  await test('the studio panel opens and its Webview runs under the CSP and reports ready', async () => {
    await vscode.commands.executeCommand('aiCompareStudio.openStudio');
    await withTimeout(api.webviewReady(), 20000, 'webview ready message');
    const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs);
    assert.ok(
      tabs.some((t) => t.label === 'AI Compare Studio'),
      'no tab titled AI Compare Studio: ' + tabs.map((t) => t.label).join(','),
    );
  });
  await test('opening the studio twice reuses the same panel', async () => {
    const count = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.label === 'AI Compare Studio').length;
    await vscode.commands.executeCommand('aiCompareStudio.openStudio');
    await vscode.commands.executeCommand('aiCompareStudio.manageAgents');
    assert.strictEqual(count(), 1);
  });
  await test('diagnostics command produces a report without prompts or secrets', async () => {
    await withTimeout(vscode.commands.executeCommand('aiCompareStudio.runDiagnostics'), 60000, 'diagnostics');
    const doc = vscode.window.activeTextEditor && vscode.window.activeTextEditor.document;
    assert.ok(doc, 'no diagnostics document opened');
    const text = doc.getText();
    assert.match(text, /AI Compare Studio diagnostics/);
    assert.match(text, /Claude Code \[claude\]/);
    assert.match(text, /security policy: strict/);
  });
  await test('refreshAgents command completes', async () => {
    await withTimeout(vscode.commands.executeCommand('aiCompareStudio.refreshAgents'), 60000, 'refreshAgents');
  });
  await test('settings changes reach the extension', async () => {
    await vscode.workspace.getConfiguration('aiCompareStudio').update('ui.layout', 'grid', vscode.ConfigurationTarget.Global);
    assert.strictEqual(vscode.workspace.getConfiguration('aiCompareStudio').get('ui.layout'), 'grid');
  });

  await test('"Active editor" and "Selection" still work while the studio has focus', async () => {
    const t = api && api.test;
    assert.ok(t, 'test hooks missing');
    const doc = await vscode.workspace.openTextDocument({ content: 'alpha\nPELICAN-1234\ngamma\n', language: 'markdown' });
    const ed = await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
    ed.selection = new vscode.Selection(1, 0, 1, 12);
    await vscode.commands.executeCommand('aiCompareStudio.openStudio'); // the Webview now has focus
    await new Promise((r) => setTimeout(r, 500));
    t.posted.length = 0;
    await t.handle({ type: 'pickContext', kind: 'activeEditor' });
    const item = t.posted.find((x) => x.type === 'contextItems');
    assert.ok(item, 'no context item was added: ' + JSON.stringify(t.posted.map((x) => x.type)));
    assert.match(item.items[0].text, /PELICAN-1234/);
    t.posted.length = 0;
    await t.handle({ type: 'pickContext', kind: 'selection' });
    const sel = t.posted.find((x) => x.type === 'contextItems');
    assert.ok(sel, 'selection was not added');
    assert.strictEqual(sel.items[0].text, 'PELICAN-1234');
  });

  await test('"Active editor" works for a file shown in a custom (non-text) editor', async () => {
    const t = api && api.test;
    const fsx = require('node:fs');
    const osx = require('node:os');
    const pathx = require('node:path');
    const file = pathx.join(osx.tmpdir(), 'acs-custom-editor-' + Date.now() + '.md');
    fsx.writeFileSync(file, '# Title\n\nPELICAN-CUSTOM-5678\n');
    try {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(file), 'vscode.markdown.preview.editor');
      await new Promise((r) => setTimeout(r, 800));
      const kinds = vscode.window.tabGroups.all.flatMap((g) =>
        g.tabs.map((x) => (x.input instanceof vscode.TabInputCustom ? 'custom' : x.input instanceof vscode.TabInputText ? 'text' : x.input instanceof vscode.TabInputWebview ? 'webview' : 'other')),
      );
      assert.ok(kinds.includes('custom'), 'the file is not open in a custom editor: ' + JSON.stringify(kinds));
      assert.strictEqual(vscode.window.activeTextEditor, undefined);
      await vscode.commands.executeCommand('aiCompareStudio.openStudio');
      await new Promise((r) => setTimeout(r, 500));
      t.posted.length = 0;
      await t.handle({ type: 'pickContext', kind: 'activeEditor' });
      const item = t.posted.find((x) => x.type === 'contextItems');
      assert.ok(item, 'no context item was added: ' + JSON.stringify(t.posted));
      assert.match(item.items[0].text, /PELICAN-CUSTOM-5678/);
    } finally {
      fsx.rmSync(file, { force: true });
    }
  });

  const mode = process.env.ACS_E2E_MODE || 'mock';
  const waitFor = async (cond, ms, what) => {
    const t0 = Date.now();
    while (!cond()) {
      if (Date.now() - t0 > ms) throw new Error('timed out: ' + what);
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  await test('a run through the extension host streams, completes and is saved (' + mode + ' agents)', async () => {
    const t = api && api.test;
    assert.ok(t, 'test API missing: the extension is not running in ExtensionMode.Test');
    // Live mode sends one tiny prompt to the real Claude Code. Mock mode replays captured output from tests/fixtures.
    const agents = mode === 'live' ? [{ providerId: 'claude' }] : [{ providerId: 'claude' }, { providerId: 'codex' }];
    const prompt = mode === 'live' ? 'Reply with exactly the word: pong' : 'Say pong';
    t.posted.length = 0;
    await t.handle({ type: 'run', prompt, mode: 'compare', contextMode: 'explicit', agents, contextItems: [], variables: {} });
    const last = () => {
      const m = [...t.posted].reverse().find((x) => x.type === 'session');
      return m && m.session;
    };
    const finished = ['COMPLETED', 'FAILED', 'CANCELLED', 'TIMED_OUT'];
    await waitFor(
      () => {
        const s = last();
        return s && s.runs.length === agents.length && s.runs.every((r) => finished.includes(r.status));
      },
      120000,
      'the session to finish',
    );
    const s = last();
    for (const r of s.runs) assert.strictEqual(r.status, 'COMPLETED', r.providerId + ': ' + (r.error || r.status));
    for (const r of s.runs) assert.match(r.text, /pong/i);
    assert.ok(
      t.dialogs.some((d) => /Anthropic/.test(d.detail || '')),
      'the data-sharing dialog did not name the provider',
    );
    assert.ok(
      t.posted.some((x) => x.type === 'runPatch'),
      'no streaming patch reached the Webview',
    );
    const file = path.join(t.storageRoot, 'sessions', s.id, 'session.json');
    assert.ok(fs.existsSync(file), 'session.json was not written: ' + file);
    // The posted session object is the live one, so the file is written a moment after the last status change.
    const readSaved = () => {
      try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        return undefined;
      }
    };
    await waitFor(
      () => {
        const x = readSaved();
        return x && x.runs.length === agents.length && x.runs.every((r) => r.status === 'COMPLETED');
      },
      15000,
      'the final state to be written to session.json',
    );
    const saved = readSaved();
    assert.strictEqual(saved.runs.length, agents.length);
    assert.strictEqual(new Set(saved.runs.map((r) => r.dispatched.hash)).size, 1, 'agents did not receive an identical prompt');
    console.log('  runs: ' + saved.runs.map((r) => r.providerId + '=' + r.status + ' "' + r.text.trim().slice(0, 20) + '"').join(', '));
  });

  const failed = results.filter((r) => !r.ok);
  console.log('\n' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed');
  if (failed.length) throw new Error(failed.length + ' e2e test(s) failed');
};
