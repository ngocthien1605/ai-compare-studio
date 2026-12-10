import { redactSecrets } from '../security/redact';

export type LogLevel = 'error' | 'warn' | 'info' | 'debug';
const ORDER: Record<LogLevel, number> = { error: 0, warn: 1, info: 2, debug: 3 };

export interface Logger {
  error(msg: string, err?: unknown): void;
  warn(msg: string): void;
  info(msg: string): void;
  debug(msg: string): void;
}

export class SinkLogger implements Logger {
  constructor(
    private readonly sink: (line: string) => void,
    private level: () => LogLevel = () => 'info',
  ) {}
  private write(l: LogLevel, msg: string): void {
    if (ORDER[l] > ORDER[this.level()]) return;
    this.sink(`${new Date().toISOString()} [${l}] ${redactSecrets(msg).text}`);
  }
  error(msg: string, err?: unknown): void {
    this.write('error', err ? `${msg}: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}` : msg);
  }
  warn(msg: string): void {
    this.write('warn', msg);
  }
  info(msg: string): void {
    this.write('info', msg);
  }
  debug(msg: string): void {
    this.write('debug', msg);
  }
}

export const nullLogger: Logger = { error() {}, warn() {}, info() {}, debug() {} };
