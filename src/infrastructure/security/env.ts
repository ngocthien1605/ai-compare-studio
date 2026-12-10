/** Environment handed to child processes. */
const MINIMAL_KEYS = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SystemDrive', 'windir', 'COMSPEC', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'LANG', 'TERM'];

export function childEnv(extra: Record<string, string | undefined> = {}, minimal = false): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (minimal && !MINIMAL_KEYS.includes(k)) continue;
    if (k === 'ELECTRON_RUN_AS_NODE' || k.startsWith('VSCODE_') || k === 'ELECTRON_NO_ATTACH_CONSOLE') continue;
    out[k] = v;
  }
  out.NO_COLOR = '1';
  out.FORCE_COLOR = '0';
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete out[k];
    else out[k] = v;
  }
  return out;
}
