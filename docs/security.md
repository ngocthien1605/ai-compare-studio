# Security

This page says what the extension does to protect you, and, just as important, what it cannot do.

## The short version

- Local first. The extension makes **no network requests of its own** and has **no telemetry**. A search of the source for network code finds none; the only things that talk to the internet are the agent tools you run (Claude Code, Codex, Copilot, PI, Grok, or your custom tool), each with its own sign-in.
- It does not read, copy, store or export sign-in tokens. It never reads the sign-in files of other tools or extensions or a browser profile.
- It does not install anything. If a tool is missing it shows the install command from the vendor's documentation and stops.
- **A read-only prompt is not a sandbox.** The extension tells you, per agent and per run, which limits the tool enforces and which it does not.

## Data leaves your computer when you press Send

Because each agent tool sends your prompt to its provider, the extension asks you to confirm **before the first send to each provider**, and every time you attach context, use workspace mode or use implementation mode. The confirmation names who receives the data (for example "Anthropic" for Claude Code), says that the extension itself sends nothing, and lists warnings (unresolved placeholders, excluded files, tools that cannot be limited).

Judging, cross review and consolidation send the original prompt **and the other agents' answers** to the agents you pick. You are asked again. If you pick an agent that never saw your prompt, the confirmation says your code in the answers will be shared with it.

## Execution

| Risk                     | What the extension does                                                                                                                                                                                                                                                                                               |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shell injection          | Programs start with `shell: false` and an argument array. No command string is ever built. On Windows an npm `.cmd` launcher is read and replaced with `node <script.js>` so that no `cmd.exe` re-parsing of your prompt can happen.                                                                                  |
| Prompt in command line   | The prompt goes through standard input wherever the tool allows it. Copilot CLI needs it on the command line, so it is limited to about 28,000 characters.                                                                                                                                                            |
| Approve-everything flags | Never used by default. The only such flag is `--allow-all-tools` for Copilot, which will not run non-interactively without it; it is always paired with an allow or deny list. A unit test fails if any other bypass flag (`--dangerously-…`, `bypassPermissions`, `--yolo`, `--force`, …) appears in a command line. |
| Environment              | Child processes get your normal environment minus `ELECTRON_RUN_AS_NODE` and `VSCODE_*`. Custom agents get a minimal environment plus only the variable names in `envRefs`.                                                                                                                                           |
| Runaway agents           | Per-agent and whole-run timeouts, a limit on parallel agents, a cap on stored output, and "Cancel" kills the whole process tree.                                                                                                                                                                                      |
| Leftover processes       | All runs are cancelled when the extension shuts down.                                                                                                                                                                                                                                                                 |

### Security policy (setting `aiCompareStudio.security.policy`)

- **strict** (default): if an agent cannot enforce the requested limit (for example "tools off" for Codex), that agent is **blocked** and the run record says why.
- **standard**: you get a confirmation that names what is not enforced, and you may continue at your own risk.
- Write access for an agent whose tool cannot limit writes to the workspace (Copilot, PI, Grok, custom) is blocked unless you turn on `aiCompareStudio.security.allowUnrestrictedAgents`. It is off by default and can only be set in your user settings.
- The app never silently falls back to a less safe mode. A blocked agent shows as FAILED with the reason; the others still run.

## What each access level really means

| Level           | Used for                   | Real limit                                                                                                                                                                                    |
| --------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| no-tools        | Explicit context (default) | Claude: tools removed (verified). Others: see [provider-capabilities.md](provider-capabilities.md). Where a tool has no such switch, the app says "not enforced".                             |
| read-only       | Workspace context          | The tool's own read-only mode. It can still read files, including ones you did not attach, and send what it reads to its provider. The attach-time filtering (below) does **not** limit this. |
| workspace-write | Implementation mode        | Only inside a separate Git worktree. A worktree isolates files only; the agent can still run commands that use your network, databases and credentials.                                       |

## Context sent to agents

- Files come from the workspace. A path outside the workspace (an absolute path, or one using `..`) is refused unless you chose that file in the native file dialog or from the Explorer menu. A link (symbolic link or junction) inside the workspace that leads outside it is refused too.
- Files ignored by Git, matching your ignore patterns, binary, over the size limit, or on the **sensitive list** are left out and listed with the reason. The sensitive list covers `.env` files, private keys and certificates (`*.pem`, `*.key`, `*.pfx`, …), `id_rsa*`, `.npmrc`, `.netrc`, `.git-credentials`, `credentials*`, `secrets.*`, Terraform state and variable files, `local.settings.json`, `*.kdbx`, and the folders `.aws`, `.ssh`, `.azure`, `.gnupg`, `.codex`, `.gemini` (the Gemini CLI folder is still protected, even though Gemini CLI is no longer supported). Sensitive files cannot be added back by an ignore setting; if you attach one on purpose it is still excluded.
- Secret-looking text inside the included files is replaced with `[REDACTED]` (private keys, Anthropic, OpenAI, GitHub, AWS, Google and Slack keys, JWTs, bearer tokens, connection-string keys, and "name = value" assignments whose value looks like a secret). Redaction is pattern matching, so it can miss things. Review the context list before you send.
- Each run stores a manifest of what was included (path, size, hash, number of redactions) and what was excluded and why.

## Webview

- Content Security Policy: `default-src 'none'`; script only with a per-load nonce; styles, images and fonts only from the extension folder. No remote resources, no inline scripts, no `eval`.
- The page can only post messages from a fixed list. The host validates each one with zod (length limits, enumerations, id patterns). Invalid messages are dropped and logged. Settings the Webview may change are an allow-list with value checks; the security keys ask for a confirmation in VS Code (a native dialog the Webview cannot click).
- Variables that come from your editor (current file, selected text, language, branch) are produced by the host. The Webview cannot supply them.
- Agent output is untrusted. It is parsed as Markdown and then sanitised (no scripts, images, forms, styles, iframes or live links). Links are shown as text with the address in a tooltip. Opening a link would need an explicit host action, which the app does not offer for agent text.
- The UI check in `scripts/ui-check.mjs` feeds hostile Markdown (script tag, `onerror` image, `javascript:` link) through the real bundle in Chrome under the same CSP and confirms nothing runs.

## Workspace Trust

The extension declares limited support in untrusted workspaces and does not start agents there. Commands explain why and offer "Manage Workspace Trust". Virtual workspaces are not supported.

## Custom agents

A custom agent is a program with arguments that you define in settings. It is treated as executable configuration:

1. It is **off** until you review the exact command line, input mode, output mode, working-folder rule and environment names, then press **Review and trust**.
2. Trust is stored with a hash of the configuration. If you change anything, trust is gone.
3. Custom agents cannot be defined in workspace settings (the settings are machine scope), so a cloned repository cannot add one.

## Settings that run programs

`providers.executablePaths`, `worktree.verifyCommand`, `customAgents`, `storage.location`, `security.*` are **machine scope** settings: a workspace's `.vscode/settings.json` cannot change them. Choosing an executable from the Agents page asks you to confirm the exact file.

## Git

- Worktrees are created from a validated commit hash and placed in a sibling folder (`.ai-compare-worktrees`) or the folder you configure. Branch names are built from validated ids.
- The extension **never** merges, pushes, force-deletes branches or removes a worktree that has uncommitted changes without a second confirmation that lists the files. Branches are removed only with `git branch -d` (which refuses unmerged work).
- If the repository looks like a D365 F&O project (large metadata folders), a warning explains that a worktree copy may be large and that a verify command should not be pointed at a shared database.

## Exports and logs

- Exports (Markdown, JSON, HTML) contain your prompt, the agents' answers, scores and a context manifest (names, sizes, hashes). They leave out the composed prompt that was sent to each agent, so attached file bodies are not copied. Answers are exported as they are and can quote file content. Strings are redacted before they are written. Raw logs are included only if you turn on `aiCompareStudio.export.includeRawLogs`, and are redacted too.
- The session history in the storage folder is not an export: it keeps the composed prompts (with attached file bodies, redacted) so that reruns and follow-ups work. Delete a session to remove them.
- Several VS Code windows share one storage folder. Exports of the same session are queued, and a window only repairs sessions that no live window owns.
- The HTML report has its own CSP and every value is HTML-escaped.
- The Output channel redacts secret-looking text. Debug logging is off by default.

## Known limits (honest list)

- Redaction and sensitive-file lists are pattern based; they reduce, not remove, the chance of leaking secrets.
- Prompt injection: an agent's answer can contain text that tries to steer the judge or a later agent. Answers are fenced and labelled as data, which helps but is not a guarantee.
- You cannot see what an agent tool does with the data after it receives it. Check each tool's own privacy terms.
- Copilot's and PI's tool restrictions are documented but not exercised live on this build; Codex cannot disable its tools. Grok's read-only restrictions were exercised live (a write and a shell command were refused), but Grok has no flag that turns every tool off and its sandbox does nothing on Windows.
- A custom agent's "read-only" claim is yours; the extension cannot verify it.
- Windows only was tested. macOS and Linux paths exist in the launcher code but were not run.
