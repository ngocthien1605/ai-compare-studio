import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { lock } from 'proper-lockfile';
import { redactSecrets } from '../infrastructure/security/redact';
import { atomicWriteTarget, readJson, writeFileAtomic } from '../infrastructure/storage/jsonStore';
import { aggregate } from './evaluation';
import type { RunRecord, Session } from './types';

export type ExportFormat = 'markdown' | 'json' | 'html';

export interface ExportOptions {
  formats: ExportFormat[];
  includeRawLogs: boolean;
  /** Reads a raw log relative to the session folder. */
  readArtifact?: (rel: string) => Promise<string | undefined>;
}

const clean = (s: string): string => redactSecrets(s).text;

/** Redact every string inside a value. Done before JSON.stringify, because JSON escaping (\") would hide quotes from the patterns. */
export function redactDeep<T>(v: T): T {
  if (typeof v === 'string') return clean(v) as unknown as T;
  if (Array.isArray(v)) return v.map(redactDeep) as unknown as T;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactDeep(x)])) as T;
  return v;
}

/** Copy a session for export without composed prompts or their attached file bodies. */
export function exportableSession(session: Session): Session {
  return {
    ...session,
    runs: session.runs.map((r) => {
      if (!r.dispatched) return r;
      const { text: _omit, ...rest } = r.dispatched;
      return { ...r, dispatched: rest as typeof r.dispatched };
    }),
  };
}

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function fileSafe(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 60) || 'x';
}

function latestResponses(session: Session): RunRecord[] {
  const byProvider = new Map<string, RunRecord>();
  for (const r of session.runs) if (r.role === 'response' || r.role === 'implementation') byProvider.set(r.providerId, r);
  return [...byProvider.values()];
}

export function evaluationMarkdown(session: Session): string {
  if (!session.judgements.length) return '_No evaluation was run for this session._\n';
  const ranked = aggregate(session.judgements, session.runs);
  const out: string[] = [
    '# Evaluation',
    '',
    "Scores are 0-10 and are weighted by the rubric. Totals are computed by the extension from the judges' criterion scores. They are subjective judgements, not proof.",
    '',
  ];
  out.push('| Rank | Agent | Mean score | Judges | Spread | Judges disagree |', '|---|---|---|---|---|---|');
  ranked.forEach((r, i) => out.push(`| ${i + 1} | ${r.providerId} | ${r.meanScore} | ${r.scores.map((s) => s.judge + ' ' + s.score).join(', ')} | ${r.spread} | ${r.disagreement ? 'yes' : 'no'} |`));
  for (const j of session.judgements) {
    out.push('', `## Judge: ${j.judgeProviderId}${j.blind ? ' (blind)' : ''}`, `Candidate order shown to the judge: ${j.order.join(', ')}`);
    if (j.parseError) out.push('', `> Problem: ${j.parseError}`);
    for (const e of j.evaluations) {
      const run = session.runs.find((r) => r.runId === j.labelToRunId[e.candidateId]);
      out.push('', `### Candidate ${e.candidateId} (${run?.providerId ?? '?'}) - ${e.weightedScore}/10`);
      out.push(j.rubric.map((c) => `- ${c.name}: ${e.criterionScores[c.id] ?? '-'}/10`).join('\n'));
      for (const [title, list] of [
        ['Strengths', e.strengths],
        ['Weaknesses', e.weaknesses],
        ['Factual errors', e.factualErrors],
        ['Security risks', e.securityRisks],
        ['Missing requirements', e.missingRequirements],
        ['Supporting evidence', e.supportingEvidence],
        ['Uncertainties', e.uncertainties],
      ] as const) {
        const items = list.filter(Boolean);
        if (items.length) out.push('', `**${title}**`, ...items.map((x) => '- ' + x));
      }
      if (e.recommendation) out.push('', `**Recommendation:** ${e.recommendation}`);
    }
  }
  return clean(out.join('\n')) + '\n';
}

export function sessionMarkdown(session: Session): string {
  const out: string[] = [
    `# ${session.title}`,
    '',
    `Session ${session.id} - ${session.createdAt} - mode: ${session.mode}, context: ${session.contextMode}`,
    '',
    '## Prompt',
    '',
    clean(session.prompt.resolved),
    '',
  ];
  for (const r of latestResponses(session)) out.push(`## ${r.providerId} (${r.status})`, '', clean(r.text) || `_No text. ${r.error ?? ''}_`, '');
  if (session.consolidated) out.push('## Consolidated answer', '', `> ${session.consolidated.note}`, '', clean(session.consolidated.text), '');
  return out.join('\n');
}

export function reportHtml(session: Session): string {
  const ranked = aggregate(session.judgements, session.runs);
  const cards = latestResponses(session)
    .map(
      (r) =>
        `<section><h2>${esc(r.providerId)} <small>${esc(r.status)}${r.model ? ' · ' + esc(r.model) : ''}</small></h2><pre>${esc(clean(r.text) || r.error || '')}</pre>${r.usage ? `<p class="meta">tokens: ${r.usage.totalTokens ?? '?'}${r.usage.costUsd !== undefined ? ' · cost (' + esc(r.usage.costNote ?? 'reported') + '): $' + r.usage.costUsd.toFixed(4) : ''}</p>` : ''}</section>`,
    )
    .join('\n');
  const table = ranked.length
    ? `<table><thead><tr><th>Rank</th><th>Agent</th><th>Mean score</th><th>Judge disagreement</th></tr></thead><tbody>${ranked.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.providerId)}</td><td>${r.meanScore}</td><td>${r.disagreement ? 'yes' : 'no'}</td></tr>`).join('')}</tbody></table>`
    : '<p>No evaluation was run.</p>';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(session.title)}</title>
<style>body{font:14px/1.5 system-ui,sans-serif;margin:2rem auto;max-width:1100px;padding:0 1rem;color:#222;background:#fff}pre{white-space:pre-wrap;background:#f5f5f5;padding:1rem;border-radius:4px}section{margin:1.5rem 0}small,.meta{color:#666}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:.3rem .6rem}@media (prefers-color-scheme:dark){body{background:#1e1e1e;color:#ddd}pre{background:#2a2a2a}td,th{border-color:#555}}</style></head><body>
<h1>${esc(session.title)}</h1><p class="meta">Session ${esc(session.id)} · ${esc(session.createdAt)} · mode ${esc(session.mode)} · context ${esc(session.contextMode)}</p>
<h2>Prompt</h2><pre>${esc(clean(session.prompt.resolved))}</pre>
${cards}
<h2>Evaluation</h2>${table}
${session.consolidated ? `<h2>Consolidated answer</h2><p class="meta">${esc(session.consolidated.note)}</p><pre>${esc(clean(session.consolidated.text))}</pre>` : ''}
</body></html>`;
}

type ExportResult = { dir: string; files: string[] };
const pendingExports = new Map<string, Promise<ExportResult>>();

export async function exportSession(session: Session, outRoot: string, opts: ExportOptions): Promise<ExportResult> {
  const dir = path.join(outRoot, `session-${session.id}`);
  const key = path.resolve(dir);
  // Preserve request order for this destination even if the preceding export failed.
  const previous = pendingExports.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(() => writeLockedExport(session, dir, opts));
  pendingExports.set(key, next);
  try {
    return await next;
  } finally {
    if (pendingExports.get(key) === next) pendingExports.delete(key);
  }
}

async function writeLockedExport(session: Session, dir: string, opts: ExportOptions): Promise<ExportResult> {
  await fs.mkdir(dir, { recursive: true });
  // Separate extension hosts can share the same storage root.
  const ownership = new AbortController();
  let release;
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      release = await lock(dir, { onCompromised: (error) => ownership.abort(error) });
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ELOCKED') throw err;
      if (Date.now() > deadline) throw new Error('Another export of this session is still running. Try again in a minute.');
      await delay(100);
    }
  }
  try {
    const result = await writeExport(session, dir, opts, ownership.signal);
    ownership.signal.throwIfAborted();
    return result;
  } finally {
    if (!ownership.signal.aborted) await release();
  }
}

async function removeExportFiles(dir: string, signal: AbortSignal, matches: (name: string, tempTarget: string | undefined) => boolean): Promise<void> {
  const files = await fs.readdir(dir).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return [];
    throw err;
  });
  for (const file of files) {
    signal.throwIfAborted();
    if (matches(file, atomicWriteTarget(file))) await fs.unlink(path.join(dir, file));
  }
}

async function writeExport(session: Session, dir: string, opts: ExportOptions, signal: AbortSignal): Promise<ExportResult> {
  const files: string[] = [];
  const put = async (rel: string, content: string) => {
    signal.throwIfAborted();
    await writeFileAtomic(path.join(dir, rel), content);
    files.push(rel);
  };
  const md = opts.formats.includes('markdown');
  const json = opts.formats.includes('json');
  // A crash before rename can leave legacy prompts and raw logs outside the export manifest.
  await removeExportFiles(dir, signal, (_, target) => target === 'session.json' || target === 'metadata.json');
  await removeExportFiles(path.join(dir, 'logs'), signal, (file, target) => !!target?.endsWith('.log') || (!opts.includeRawLogs && file.endsWith('.log')));
  if (!json) {
    // Partial exports reuse the directory, so remove composed prompts from legacy JSON too.
    for (const file of ['session.json', 'metadata.json']) {
      const legacy = await readJson<Record<string, unknown>>(path.join(dir, file));
      if (legacy === undefined) continue;
      if (!legacy || typeof legacy !== 'object' || !Array.isArray(legacy.runs)) throw new Error(`Cannot sanitize ${file}: invalid runs`);
      let changed = false;
      for (const run of legacy.runs) {
        if (!run || typeof run !== 'object' || Array.isArray(run)) throw new Error(`Cannot sanitize ${file}: invalid run`);
        const dispatched: unknown = run.dispatched;
        if (dispatched === undefined || dispatched === null) continue;
        if (typeof dispatched !== 'object' || Array.isArray(dispatched)) throw new Error(`Cannot sanitize ${file}: invalid dispatched prompt`);
        if ('text' in dispatched) {
          delete (dispatched as Record<string, unknown>).text;
          changed = true;
        }
      }
      if (changed) await put(file, JSON.stringify(legacy, null, 2));
    }
  }
  if (md) {
    await put('prompt.md', clean(session.prompt.resolved) + '\n');
    await put('report.md', sessionMarkdown(session));
    const used = new Map<string, number>();
    for (const r of session.runs.filter((x) => x.role === 'response' || x.role === 'implementation')) {
      const n = (used.get(r.providerId) ?? 0) + 1;
      used.set(r.providerId, n);
      await put(`responses/${fileSafe(r.providerId)}${n > 1 ? '-' + n : ''}.md`, clean(r.text) + '\n');
    }
    for (const r of session.runs.filter((x) => x.role === 'review')) {
      const target = session.runs.find((t) => t.runId === r.targetRunIds?.[0]);
      await put(`reviews/${fileSafe(r.providerId)}-on-${fileSafe(target?.providerId ?? 'unknown')}-${fileSafe(r.runId.slice(-6))}.md`, clean(r.text) + '\n');
    }
    await put('evaluation.md', evaluationMarkdown(session));
    if (session.consolidated) await put('consolidated.md', clean(session.consolidated.text) + '\n');
    const impl = session.runs.filter((r) => r.implementation);
    if (impl.length) {
      await put(
        'git-diff-summary.md',
        impl
          .map(
            (r) =>
              `## ${r.providerId}\n\nBranch: ${r.worktree?.branch ?? '-'}\n\nChanged files:\n${r.implementation!.changedFiles.map((f) => '- ' + f).join('\n')}\n\n\`\`\`\n${r.implementation!.diffStat}\n\`\`\`\n${r.implementation!.verify ? `\nVerification (${r.implementation!.verify.command.join(' ')}): exit ${r.implementation!.verify.exitCode}\n` : ''}`,
          )
          .join('\n'),
      );
    }
  }
  if (json) {
    await put('context-manifest.json', JSON.stringify(redactDeep(session.context ?? null), null, 2));
    const redacted = redactDeep(exportableSession(session));
    await put('metadata.json', JSON.stringify({ ...redacted, runs: redacted.runs.map((r) => ({ ...r, text: undefined, textFile: `responses/${fileSafe(r.providerId)}.md` })) }, null, 2));
    await put('session.json', JSON.stringify(redacted, null, 2));
    await put('evaluation.json', JSON.stringify(redacted.judgements, null, 2));
  }
  if (opts.formats.includes('html')) await put('report.html', reportHtml(session));
  if (opts.includeRawLogs && opts.readArtifact) {
    for (const r of session.runs) {
      if (!r.rawLogFile) continue;
      const raw = await opts.readArtifact(r.rawLogFile);
      if (raw) await put(`logs/${fileSafe(r.providerId)}-${fileSafe(r.runId.slice(-6))}.log`, clean(raw));
    }
  }
  return { dir, files };
}
