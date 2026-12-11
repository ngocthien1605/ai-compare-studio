#!/usr/bin/env node
// Deterministic mock of the provider CLIs used by the automated tests. It never contacts a network.
// Behaviour comes from MOCK_* environment variables so each test can pick a scenario.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flavour = process.env.MOCK_FLAVOUR ?? path.basename(process.argv[1] ?? '').replace(/^mock-|\.mjs$/g, '') ?? 'claude';
const scenario = process.env['MOCK_SCENARIO_' + flavour.toUpperCase()] ?? process.env.MOCK_SCENARIO ?? 'ok';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (args.includes('--version')) {
  console.log(flavour === 'claude' ? '9.9.9 (Claude Code)' : `${flavour}-cli 9.9.9`);
  process.exit(0);
}
if (args[0] === 'auth' && args[1] === 'status') {
  console.log(JSON.stringify({ loggedIn: process.env.MOCK_LOGGED_IN !== '0', authMethod: 'mock', subscriptionType: 'test' }));
  process.exit(0);
}
if (args[0] === 'login' && args[1] === 'status') {
  console.log('Logged in using mock');
  process.exit(0);
}

if (args[0] === 'debug' && args[1] === 'models') {
  console.log(
    JSON.stringify({
      models: [
        { slug: 'mock-codex-1', visibility: 'list' },
        { slug: 'mock-hidden', visibility: 'hide' },
        { slug: 'mock-codex-2', visibility: 'list' },
      ],
    }),
  );
  process.exit(0);
}

let stdin = '';
process.stdin.setEncoding('utf8');
for await (const c of process.stdin) stdin += c;

if (process.env.MOCK_RECORD) fs.writeFileSync(process.env.MOCK_RECORD, JSON.stringify({ args, stdin, cwd: process.cwd(), env: Object.keys(process.env) }));

const delay = Number(process.env.MOCK_DELAY_MS ?? 0);
const replay = (file) => fs.readFileSync(path.join(here, file), 'utf8').split('\n').filter(Boolean);

if (scenario === 'crash') {
  process.stderr.write('boom: something went wrong\n');
  process.exit(3);
}
if (scenario === 'auth') {
  process.stderr.write('Error: not logged in. Please log in.\n');
  process.exit(1);
}
if (scenario === 'hang') {
  // Spawn a grandchild that also hangs, to prove that the whole tree is killed.
  const { spawn } = await import('node:child_process');
  // The grandchild writes its own pid, so the test watches the real process and not a launcher that spawned it.
  const code = process.env.MOCK_PIDFILE ? `require('node:fs').writeFileSync(process.env.MOCK_PIDFILE, String(process.pid)); setInterval(()=>{},1000)` : 'setInterval(()=>{},1000)';
  spawn(process.execPath, ['-e', code], { stdio: 'ignore', env: process.env });
  setInterval(() => {}, 1000);
  await new Promise(() => {});
}
if (scenario === 'flaky') {
  const marker = process.env.MOCK_MARKER;
  if (marker && !fs.existsSync(marker)) {
    fs.writeFileSync(marker, '1');
    process.stderr.write('transient failure\n');
    process.exit(2);
  }
}

const file = { claude: 'claude-pong.jsonl', codex: 'codex-pong.jsonl' }[flavour];
if (flavour === 'claude' || flavour === 'codex') {
  for (const line of replay(file)) {
    process.stdout.write(line + '\n');
    if (delay) await sleep(delay);
  }
} else if (flavour === 'text') {
  for (const part of ['Hello ', 'from ', 'mock']) {
    process.stdout.write(part);
    if (delay) await sleep(delay);
  }
} else if (flavour === 'judge' || flavour === 'judgetext') {
  // Behaves like a judge: finds the candidate labels in the prompt and scores them. MOCK_SCENARIO_JUDGE=garbage returns prose instead.
  const labels = [...(stdin + '\n' + process.argv.slice(2).join('\n')).matchAll(/<<<CANDIDATE ([A-Z]) [0-9a-f]+>>>/g)].map((m) => m[1]);
  const ids = [...new Set(process.env.MOCK_JUDGE_RUBRIC_IDS ? process.env.MOCK_JUDGE_RUBRIC_IDS.split(',') : ['accuracy', 'security', 'completeness', 'feasibility', 'maintainability'])];
  const out =
    scenario === 'garbage'
      ? 'I prefer the first one, it looks better.'
      : '```json\n' +
        JSON.stringify({
          evaluations: labels.map((l, i) => ({
            candidateId: l,
            criterionScores: Object.fromEntries(ids.map((id) => [id, 9 - i * 3])),
            strengths: ['clear'],
            weaknesses: [],
            recommendation: 'ok',
            weightedScore: 100,
          })),
        }) +
        '\n```';
  if (flavour === 'judgetext')
    process.stdout.write(out + '\n'); // plain text, for agents whose CLI prints plain text (Copilot)
  else {
    process.stdout.write(JSON.stringify({ type: 'item.completed', item: { id: 'i', type: 'agent_message', text: out } }) + '\n');
    process.stdout.write(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } }) + '\n');
  }
} else if (flavour === 'writer') {
  // Pretends to be an implementation agent: writes a file into its working folder.
  fs.writeFileSync(path.join(process.cwd(), 'implemented-by-' + (process.env.MOCK_WHO ?? 'agent') + '.txt'), 'hello\n');
  for (const line of replay('codex-pong.jsonl')) process.stdout.write(line + '\n');
} else if (flavour === 'echo') {
  // Echo the prompt back as the answer: lets tests verify exactly what was dispatched.
  const text = `ECHO:${stdin}`;
  process.stdout.write(JSON.stringify({ type: 'item.completed', item: { id: 'i', type: 'agent_message', text } }) + '\n');
  process.stdout.write(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } }) + '\n');
}
process.exit(0);
