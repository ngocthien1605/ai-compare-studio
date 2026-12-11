import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { assertSafeId, safeJoin } from '../infrastructure/security/paths';
import { ensureDir, readJson, writeFileAtomic, writeJsonAtomic } from '../infrastructure/storage/jsonStore';
import { newId } from './hash';
import { isTerminal } from './stateMachine';
import type { Session, SessionSummary } from './types';

function pidIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'; // exists, but belongs to someone else
  }
}

export class SessionStore {
  private readonly saving = new Map<string, Promise<void>>();
  constructor(
    readonly root: string,
    private readonly ownerPid: number = process.pid,
    private readonly isAlive: (pid: number) => boolean = pidIsAlive,
  ) {}

  private dir(id: string): string {
    return safeJoin(this.root, 'sessions', assertSafeId(id, 'session id'));
  }
  sessionFile(id: string): string {
    return path.join(this.dir(id), 'session.json');
  }
  artifactPath(id: string, ...rel: string[]): string {
    return safeJoin(this.dir(id), ...rel);
  }

  async save(session: Session): Promise<void> {
    session.updatedAt = new Date().toISOString();
    session.ownerPid = this.ownerPid;
    const prev = this.saving.get(session.id) ?? Promise.resolve();
    // Serialise writes per session so an older snapshot can never overwrite a newer one.
    const next = prev.catch(() => undefined).then(() => writeJsonAtomic(this.sessionFile(session.id), session));
    this.saving.set(session.id, next);
    await next;
  }

  async load(id: string): Promise<Session | undefined> {
    return readJson<Session>(this.sessionFile(id));
  }

  async writeArtifact(id: string, rel: string, content: string): Promise<string> {
    const p = this.artifactPath(id, rel);
    await writeFileAtomic(p, content);
    return p;
  }

  async list(): Promise<SessionSummary[]> {
    const base = path.join(this.root, 'sessions');
    let names: string[] = [];
    try {
      names = await fs.readdir(base);
    } catch {
      return [];
    }
    const out: SessionSummary[] = [];
    for (const name of names) {
      try {
        const s = await this.load(name);
        if (s) out.push(summarize(s));
      } catch {
        /* a corrupt session must not hide the others */
      }
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async delete(id: string): Promise<void> {
    await fs.rm(this.dir(id), { recursive: true, force: true });
  }

  async rename(id: string, title: string): Promise<Session | undefined> {
    const s = await this.load(id);
    if (!s) return undefined;
    s.title = title.trim().slice(0, 120) || s.title;
    await this.save(s);
    return s;
  }

  /** New session with the same prompt, agents and context settings; runs are not copied. */
  async duplicate(id: string): Promise<Session | undefined> {
    const s = await this.load(id);
    if (!s) return undefined;
    const copy: Session = {
      ...structuredClone(s),
      id: newId(),
      title: `${s.title} (copy)`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      runs: [],
      judgements: [],
      consolidated: undefined,
      workflow: undefined,
      errors: [],
    };
    await this.save(copy);
    return copy;
  }

  /** Mark runs that were still active when the extension host stopped. Returns the affected session ids. */
  async markInterrupted(): Promise<string[]> {
    const touched: string[] = [];
    const base = path.join(this.root, 'sessions');
    let names: string[] = [];
    try {
      names = await fs.readdir(base);
    } catch {
      return touched;
    }
    for (const name of names) {
      const s = await this.load(name).catch(() => undefined);
      if (!s) continue;
      // Several VS Code windows share this folder. A session saved by another window that is still running is not ours to repair.
      const otherHostAlive = !!s.ownerPid && s.ownerPid !== this.ownerPid && Date.now() - Date.parse(s.updatedAt) < 24 * 3600_000 && this.isAlive(s.ownerPid);
      if (otherHostAlive) continue;
      let changed = false;
      for (const r of s.runs) {
        if (!isTerminal(r.status) && r.status !== 'IDLE') {
          r.status = 'INTERRUPTED';
          r.endedAt = new Date().toISOString();
          r.error = r.error ?? 'The extension host stopped while this agent was running.';
          changed = true;
        }
      }
      if (changed) {
        await this.save(s);
        touched.push(s.id);
      }
    }
    return touched;
  }

  async applyRetention(days: number, now = Date.now(), onRemoved?: (id: string) => void): Promise<number> {
    if (days <= 0) return 0;
    const cutoff = now - days * 86400_000;
    let removed = 0;
    for (const s of await this.list()) {
      if (Date.parse(s.updatedAt) < cutoff) {
        await this.delete(s.id);
        onRemoved?.(s.id);
        removed++;
      }
    }
    return removed;
  }
}

export function summarize(s: Session): SessionSummary {
  const statuses: SessionSummary['statuses'] = {};
  for (const r of s.runs.filter((x) => x.role === 'response' || x.role === 'implementation')) statuses[r.providerId] = r.status;
  return {
    id: s.id,
    title: s.title,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    mode: s.mode,
    agents: s.agents.map((a) => a.providerId),
    statuses,
    promptPreview: s.prompt.raw.replace(/\s+/g, ' ').slice(0, 160),
    interrupted: s.runs.some((r) => r.status === 'INTERRUPTED'),
  };
}

export async function ensureStore(root: string): Promise<SessionStore> {
  await ensureDir(path.join(root, 'sessions'));
  return new SessionStore(root);
}
