/** Small glob matcher (** * ? {a,b}) for ignore lists. Patterns without "/" match the base name at any depth. */
export function globToRegExp(pattern: string): RegExp {
  const p = pattern.replace(/\\/g, '/');
  const anyDepth = !p.includes('/');
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
    if (c === '*') {
      if (p[i + 1] === '*') {
        i++;
        if (p[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = p.indexOf('}', i);
      if (end > i) {
        re +=
          '(?:' +
          p
            .slice(i + 1, end)
            .split(',')
            .map(escapeRe)
            .join('|') +
          ')';
        i = end;
      } else re += '\\{';
    } else re += escapeRe(c);
  }
  if (p.endsWith('/')) re += '.*';
  return new RegExp((anyDepth ? '(?:^|/)' : '^') + re + '$', 'i');
}

function escapeRe(s: string): string {
  return s.replace(/[.+^${}()|[\]\\]/g, '\\$&');
}

export class GlobSet {
  private readonly res: RegExp[];
  constructor(patterns: string[]) {
    this.res = patterns.filter((p) => p.trim() && !p.startsWith('#')).map(globToRegExp);
  }
  matches(relPosixPath: string): boolean {
    return this.res.some((r) => r.test(relPosixPath));
  }
}
