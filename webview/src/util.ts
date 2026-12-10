import type { RunRecord, RunStatus } from '../../src/core/types';

export function fmtDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '-';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

export function elapsed(run: RunRecord, now: number): number | undefined {
  if (!run.startedAt) return undefined;
  const end = run.endedAt ? Date.parse(run.endedAt) : now;
  return end - Date.parse(run.startedAt);
}

export function fmtNum(n: number | undefined): string {
  return n === undefined ? '-' : n.toLocaleString();
}

export function statusTone(s: RunStatus): 'ok' | 'bad' | 'warn' | 'run' | '' {
  switch (s) {
    case 'COMPLETED':
      return 'ok';
    case 'FAILED':
    case 'TIMED_OUT':
      return 'bad';
    case 'CANCELLED':
    case 'INTERRUPTED':
      return 'warn';
    case 'QUEUED':
    case 'STARTING':
    case 'RUNNING':
    case 'WAITING_FOR_APPROVAL':
      return 'run';
    default:
      return '';
  }
}

export const STATUS_LABEL: Record<RunStatus, string> = {
  IDLE: 'Idle',
  QUEUED: 'Queued',
  STARTING: 'Starting',
  RUNNING: 'Running',
  WAITING_FOR_APPROVAL: 'Waiting for approval',
  COMPLETED: 'Completed',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
  TIMED_OUT: 'Timed out',
  INTERRUPTED: 'Interrupted',
};

export function shortHash(h: string | undefined): string {
  return h ? h.slice(0, 10) : '-';
}

export function timeAgo(iso: string): string {
  const d = Date.now() - Date.parse(iso);
  if (d < 60000) return 'just now';
  if (d < 3600000) return `${Math.floor(d / 60000)} min ago`;
  if (d < 86400000) return `${Math.floor(d / 3600000)} h ago`;
  return new Date(iso).toLocaleDateString();
}
