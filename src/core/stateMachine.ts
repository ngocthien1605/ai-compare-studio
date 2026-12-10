import type { RunStatus } from './types';

const T: Record<RunStatus, RunStatus[]> = {
  IDLE: ['QUEUED', 'CANCELLED'],
  QUEUED: ['STARTING', 'CANCELLED', 'INTERRUPTED', 'TIMED_OUT'],
  STARTING: ['RUNNING', 'FAILED', 'CANCELLED', 'TIMED_OUT', 'INTERRUPTED', 'QUEUED'],
  // RUNNING -> QUEUED is the automatic retry of a failed comparison run.
  RUNNING: ['WAITING_FOR_APPROVAL', 'COMPLETED', 'FAILED', 'CANCELLED', 'TIMED_OUT', 'INTERRUPTED', 'QUEUED'],
  WAITING_FOR_APPROVAL: ['RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED', 'TIMED_OUT', 'INTERRUPTED'],
  COMPLETED: [],
  FAILED: [],
  CANCELLED: [],
  TIMED_OUT: [],
  INTERRUPTED: [],
};

export const TERMINAL: ReadonlySet<RunStatus> = new Set(['COMPLETED', 'FAILED', 'CANCELLED', 'TIMED_OUT', 'INTERRUPTED']);

export function isTerminal(s: RunStatus): boolean {
  return TERMINAL.has(s);
}

export function canTransition(from: RunStatus, to: RunStatus): boolean {
  return T[from].includes(to);
}

export class InvalidTransitionError extends Error {
  constructor(
    public readonly from: RunStatus,
    public readonly to: RunStatus,
  ) {
    super(`Invalid run state transition ${from} -> ${to}`);
  }
}

export function assertTransition(from: RunStatus, to: RunStatus): void {
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
}
