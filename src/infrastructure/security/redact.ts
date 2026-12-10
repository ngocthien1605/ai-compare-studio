/** Secret redaction. Patterns are deliberately conservative: they target well-known token shapes and "name = value" assignments. */
const RULES: { name: string; re: RegExp; replace?: (m: string, ...g: string[]) => string }[] = [
  { name: 'private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { name: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{16,}/g },
  { name: 'openai-key', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/g },
  { name: 'github-token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g },
  { name: 'github-pat', re: /\bgithub_pat_[A-Za-z0-9_]{40,}\b/g },
  { name: 'aws-access-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: 'slack-token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  { name: 'bearer', re: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi, replace: (_m, p1) => `${p1}[REDACTED]` },
  {
    name: 'connection-string',
    re: /\b(AccountKey|SharedAccessKey|Password|Pwd|SharedAccessSignature)\s*=\s*[^;\s"']{4,}/gi,
    replace: (_m, p1) => `${p1}=[REDACTED]`,
  },
  {
    name: 'assignment',
    re: /\b([A-Za-z0-9_.-]*(?:password|passwd|secret|token|api[_-]?key|apikey|access[_-]?key|client[_-]?secret|private[_-]?key)[A-Za-z0-9_.-]*)(\s*[:=]\s*)(["']?)([^\s"'\r\n,;]{8,})\3/gi,
    replace: (m, name, sep, q, value) => (looksLikeSecretValue(value) ? `${name}${sep}${q}[REDACTED]${q}` : m),
  },
];

/** A value counts as a secret when it has a digit and is not a plain code reference such as process.env.KEY. */
function looksLikeSecretValue(v: string): boolean {
  if (!/\d/.test(v)) return false;
  if (/^(?:process\.env|os\.environ|System\.getenv|\$\{|%[A-Za-z_]+%|\$env:)/i.test(v)) return false;
  return true;
}

export interface RedactionResult {
  text: string;
  count: number;
  kinds: string[];
}

export function redactSecrets(input: string): RedactionResult {
  let text = input;
  let count = 0;
  const kinds = new Set<string>();
  for (const rule of RULES) {
    text = text.replace(rule.re, (...args: unknown[]) => {
      const m = args[0] as string;
      if (m.includes('[REDACTED]')) return m;
      const out = rule.replace ? rule.replace(m, ...(args.slice(1) as string[])) : '[REDACTED]';
      if (out !== m) {
        count++;
        kinds.add(rule.name);
      }
      return out;
    });
  }
  return { text, count, kinds: [...kinds] };
}

export function containsSecret(input: string): boolean {
  return redactSecrets(input).count > 0;
}
