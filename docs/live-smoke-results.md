# Live smoke test results

> Historical results from the first build (0.1.0). Gemini CLI appears here because it was supported then; it was removed from AI Compare Studio afterwards. For the current four agents see the live UI test (`npm run test:vscode-ui -- --live`).

These results come from real runs of the installed command-line tools on the development computer (Windows 11), using `LIVE=1 npx vitest run tests/live`. The prompt was the smallest possible ("Reply with exactly the word: pong"), plus one file-reading check in a throw-away folder. No other paid or quota-using calls were made.

What was **not** run live: Gemini CLI and PI Agent are not installed here, and the user chose to skip installing them. GitHub Copilot CLI is installed but not signed in, so only its "not signed in" error path ran live. Those three adapters are covered by unit tests against documented command lines and output formats only. See [provider-capabilities.md](provider-capabilities.md).

Paths and the account name were replaced with placeholders. Token counts and times are what the CLIs reported (Claude's cost, where shown elsewhere in the app, is an API-equivalent estimate and not a charge on a subscription).

Result summary (5 tests passed):

| Check                                             | Result                                                                                                                                                                                                                     |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Detect installed tools                            | Claude Code 2.1.341 signed in; Codex CLI 0.173.0 signed in; Gemini and PI not installed; Copilot CLI 1.0.3 installed, sign-in state unknown                                                                                |
| Parallel run, explicit mode (no tools)            | Claude: COMPLETED "pong" (3,835 tokens, 3.2 s). Codex: COMPLETED "pong" (17,287 tokens, 7.5 s). Copilot: FAILED with a clear "not signed in" message. Gemini: FAILED "not installed". One failure did not stop the others. |
| Workspace mode, Claude reads a file               | COMPLETED, answer "PELICAN" taken from the file, Read tool activity reported, access recorded as read-only with the enforced and not-enforced limits listed                                                                |
| Explicit mode, Claude asked to read the same file | Claude had no file tool and answered "CANNOT"                                                                                                                                                                              |
| Cancel a real Claude run                          | CANCELLED                                                                                                                                                                                                                  |

## Same check inside a real VS Code window

`node scripts/e2e-vscode.mjs --live` starts a separate, throw-away VS Code (own user-data and extensions folders; your open window is untouched) with the built extension. It ran one real run through the extension host: Claude Code, prompt "Reply with exactly the word: pong", approved through the test-mode dialog hook. Result: Claude COMPLETED with "pong", streaming updates reached the Webview message channel, the session was written to `session.json` and the dispatched prompt hash was recorded. That run used the bundled `dist/extension.js`, so it also checks that bundling did not break launching the real tool. The same script without `--live` runs the extension against the mock programs (Claude and Codex both COMPLETED "pong").

Raw output of the first live test run:

```text
 RUN  v5.1.2 C:/.thien/Internal-Projects/AI-Compare-Studio

[
 {
  "id": "claude",
  "installed": true,
  "version": "2.1.341",
  "auth": "authenticated",
  "detail": "Signed in (claude.ai subscription).",
  "health": "ready",
  "path": "%USERPROFILE%\\.local\\bin\\claude.exe"
 },
 {
  "id": "codex",
  "installed": true,
  "version": "0.173.0",
  "auth": "authenticated",
  "detail": "Logged in using ChatGPT",
  "health": "ready",
  "path": "%USERPROFILE%\\AppData\\Roaming\\npm\\codex.cmd"
 },
 {
  "id": "gemini",
  "installed": false,
  "auth": "unknown",
  "detail": "\"gemini\" was not found on PATH.",
  "health": "missing"
 },
 {
  "id": "pi",
  "installed": false,
  "auth": "unknown",
  "detail": "\"pi\" was not found on PATH.",
  "health": "missing"
 },
 {
  "id": "copilot",
  "installed": true,
  "version": "1.0.3",
  "auth": "unknown",
  "detail": "Copilot keeps its sign-in outside readable config. If a run says \"No authentication information found\", run \"copilot\" and use /login.",
  "health": "ready",
  "path": "%USERPROFILE%\\AppData\\Roaming\\npm\\copilot.cmd"
 }
]
 ✓ tests/live/smoke.test.ts > live smoke (real CLIs) > detects installed providers honestly 3709ms
[
 {
  "p": "claude",
  "s": "COMPLETED",
  "t": "pong",
  "tok": 3835,
  "ms": 3187
 },
 {
  "p": "codex",
  "s": "COMPLETED",
  "t": "pong",
  "tok": 17287,
  "ms": 7474
 },
 {
  "p": "copilot",
  "s": "FAILED",
  "t": "",
  "e": "GitHub Copilot CLI is not signed in. Run \"copilot\", then type /login. Or set COPILOT_GITHUB_TOKEN / GH_TOKEN.",
  "ms": 3938
 },
 {
  "p": "gemini",
  "s": "FAILED",
  "t": "",
  "e": "Gemini CLI is not installed or not on PATH. Install Gemini CLI: npm install -g @google/gemini-cli",
  "ms": 7
 }
]
 ✓ tests/live/smoke.test.ts > live smoke (real CLIs) > runs Claude, Codex, Copilot, Gemini in parallel in explicit mode 7512ms
{
 "s": "COMPLETED",
 "t": "The magic word is **PELICAN**.",
 "tools": [
  {
   "id": "toolu_01PEHK6cJhY7qXdEBkFhcVhF",
   "name": "Read",
   "status": "completed",
   "summary": "Read: %USERPROFILE%\\AppData\\Local\\Temp\\acs-live-XXXX\\ws\\notes.txt"
  }
 ],
 "sec": {
  "access": "read-only",
  "enforced": [
   "--safe-mode: no plugins, hooks, MCP servers or CLAUDE.md",
   "only Read, Grep and Glob are available",
   "anything else is denied (dontAsk)"
  ],
  "notEnforced": [
   "Read/Grep/Glob can inspect the working folder; Claude Code applies its own path rules for other folders."
  ],
  "approvalsBypassed": false
 }
}
 ✓ tests/live/smoke.test.ts > live smoke (real CLIs) > workspace mode: Claude reads the file with read-only tools, tool activity is reported 3591ms
{
 "s": "COMPLETED",
 "t": "CANNOT. I don't have a file-reading or shell tool in this session, so I couldn't open `notes.txt`.",
 "tools": []
}
 ✓ tests/live/smoke.test.ts > live smoke (real CLIs) > explicit mode: Claude cannot read the file (tools disabled) 3169ms
 ✓ tests/live/smoke.test.ts > live smoke (real CLIs) > cancels a real Claude run 3291ms

 Test Files  1 passed (1)
      Tests  5 passed (5)
   Start at  14:47:52
   Duration  22.07s (tests 98%, import 1%, transform 1%)
```
