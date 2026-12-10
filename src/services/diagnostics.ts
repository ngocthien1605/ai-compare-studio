import * as os from 'node:os';
import type { ProviderStatus } from '../core/types';
import type { StudioSettings } from './settings';
import { redactSecrets } from '../infrastructure/security/redact';

export interface DiagnosticsInput {
  providers: ProviderStatus[];
  settings: StudioSettings;
  storageRoot: string;
  trusted: boolean;
  workspace?: string;
  configErrors: string[];
  extensionVersion?: string;
}

/** Plain-text report for troubleshooting. Contains no prompts, no answers and no credentials. */
export function renderDiagnostics(i: DiagnosticsInput): string {
  const L: string[] = [];
  L.push('AI Compare Studio diagnostics', '============================', '');
  L.push(
    `Version: ${i.extensionVersion ?? 'dev'}`,
    `Platform: ${process.platform} ${os.release()} (${process.arch})`,
    `Node (extension host): ${process.version}`,
    `Workspace trusted: ${i.trusted}`,
    `Workspace: ${i.workspace ?? '(none)'}`,
    `Storage: ${i.storageRoot}`,
    '',
  );
  L.push('Agents', '------');
  for (const p of i.providers) {
    L.push(
      `${p.displayName} [${p.id}]`,
      `  enabled: ${p.enabled}   installed: ${p.installed}   version: ${p.version ?? '-'}`,
      `  path: ${p.executablePath ?? '-'}`,
      `  auth: ${p.auth.state} - ${p.auth.detail}`,
      `  health: ${p.health.state} - ${p.health.message}`,
      `  streaming: ${p.capabilities.streaming}, resume: ${p.capabilities.resume}, readOnly: ${p.capabilities.readOnly}, noTools: ${p.capabilities.noTools}`,
    );
    if (p.lastRun) L.push(`  last run: ${p.lastRun.status} at ${p.lastRun.at}`);
  }
  L.push(
    '',
    'Settings',
    '--------',
    `security policy: ${i.settings.security.policy}; unrestricted agents allowed: ${i.settings.security.allowUnrestrictedAgents}`,
    `parallel: ${i.settings.execution.maxParallel}; timeout: ${i.settings.execution.timeoutSeconds}s; global timeout: ${i.settings.execution.globalTimeoutSeconds}s; retries: ${i.settings.execution.retryMaxAttempts}`,
    `context limit: ${i.settings.context.maxBytes} bytes; redact secrets: ${i.settings.context.redactSecrets}`,
    `raw logs in exports: ${i.settings.export.includeRawLogs}`,
  );
  if (i.configErrors.length) L.push('', 'Configuration problems', '----------------------', ...i.configErrors);
  return redactSecrets(L.join('\n')).text + '\n';
}
