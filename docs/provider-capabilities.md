# Provider capabilities

Each agent is a separate adapter in `src/providers/`. An adapter reports what its command-line tool can do, and the app shows that on the **Agents** page. Where a tool cannot do something, the app says so and does not pretend.

## How to read the status words

| Status                          | Meaning                                                                                                                                                                                                              |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Verified here**               | I ran the real tool on the build computer (Windows 11) and saw the behaviour. Versions are given.                                                                                                                    |
| **Documented, not tested here** | The command line and output format come from the vendor's official documentation or open-source code. The tool was not run live because it is not installed or not signed in. It may need adjusting when first used. |
| **Not supported**               | The tool has no such option. The app blocks or warns instead of faking it.                                                                                                                                           |
| **Needs sign-in**               | Works only after you sign in to the tool yourself.                                                                                                                                                                   |
| **Planned**                     | Not built. See [azure-roadmap.md](azure-roadmap.md).                                                                                                                                                                 |

## Matrix

|                            | Claude Code                                                            | OpenAI Codex                                                                   | GitHub Copilot CLI                                                         | PI Agent                                                                  | Grok CLI                                                                                                         | Custom CLI                                   |
| -------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Live status                | **Verified** (2.1.345, signed in; live UI test 2026-12-11)             | **Verified** (0.177.1; live UI test 2026-12-11, model served by Azure Foundry) | **Verified** (1.0.124; live UI test 2026-12-11, run through Azure Foundry) | **Verified** (1.9.1; live UI test 2026-12-11, model served by OpenRouter) | **Verified** (2.0.15; live UI test 2026-12-11, signed in through cursor.com)                                     | Tested with mock programs only               |
| Prompt delivery            | standard input                                                         | standard input                                                                 | command line, max ≈ 28,000 characters                                      | standard input is added to the message on the command line                | standard input                                                                                                   | your choice: stdin, argument or file         |
| Streaming                  | text as it is written                                                  | one message at a time (no token deltas)                                        | none (plain text at the end)                                               | text as it is written (documented)                                        | text as it is written                                                                                            | plain text or JSON lines                     |
| Tools off                  | **Verified** (`--tools ""`)                                            | Not supported (no such flag)                                                   | Documented (`--available-tools ""`)                                        | Documented (`--no-tools`)                                                 | Documented: only `todo_write` stays (no flag turns every tool off)                                               | only if you attest it                        |
| Read-only                  | **Verified** (Read, Grep, Glob only)                                   | **Verified**: writes and shell commands are rejected on Windows                | Documented (deny lists)                                                    | Documented (`--tools read,grep,find,ls`)                                  | **Verified** (allow-list read_file, list_dir, grep, glob + deny rules; a write and a shell command were refused) | only if you attest it                        |
| Write inside the workspace | Documented (`acceptEdits` with Read, Grep, Glob, Edit, Write; no Bash) | Documented (`-s workspace-write`)                                              | **Not enforceable**: blocked unless you allow unrestricted agents          | **No sandbox**: blocked unless you allow unrestricted agents              | **No sandbox** (the sandbox option does nothing on Windows): blocked unless you allow unrestricted agents        | blocked unless you allow unrestricted agents |
| Resume a session           | Yes, when "keep provider sessions" is on                               | Yes, when "keep provider sessions" is on                                       | No                                                                         | No                                                                        | No                                                                                                               | No                                           |
| Token usage                | Reported by the CLI                                                    | Reported by the CLI                                                            | Not reported                                                               | Reported (documented)                                                     | Reported by the CLI                                                                                              | Not reported                                 |
| Cost                       | API-equivalent estimate from the CLI (not a charge on a subscription)  | Not reported                                                                   | Not reported                                                               | Reported (documented)                                                     | Not reported                                                                                                     | Not reported                                 |
| Model list                 | Not queried; you type a model name                                     | Not queried                                                                    | Not queried                                                                | Not queried                                                               | From `grok models`                                                                                               | n/a                                          |

## Per-agent notes

### Claude Code (verified)

- Command shape: `claude -p --output-format stream-json --verbose --include-partial-messages --safe-mode`, prompt on standard input.
- `--safe-mode` was checked live: the init event listed no tools and no MCP servers, and the cache-creation token count fell from 92,573 to 2,324 compared with a run without it. The init metadata still names installed plugins and skills, so the "nothing is loaded" claim rests on the empty tool list, empty MCP list and the token drop, not on that metadata.
- `--bare` is **not** used: it ignores the claude.ai login.
- Access levels: no tools → `--tools "" --permission-mode dontAsk`; read-only → `--tools Read,Grep,Glob --allowedTools … --permission-mode dontAsk`; write → `--permission-mode acceptEdits` with Read, Grep, Glob, Edit, Write (no Bash).
- By default the run uses `--no-session-persistence`, so "Continue" replays the earlier text. Turn on `aiCompareStudio.execution.persistProviderSessions` to resume the real session.
- The cost figure is an estimate in API prices. With a subscription login nothing is billed per call.

### OpenAI Codex (verified)

- Command shape: `codex exec --json --skip-git-repo-check --ignore-user-config --ephemeral -s read-only -` (or `-s workspace-write`), prompt on standard input. Resume uses `codex exec resume` and passes the sandbox as `-c sandbox_mode="…"` because that command has no `-s`.
- Events are whole items (`agent_message`, `command_execution`, …) and `turn.completed.usage`. There are no token deltas.
- **Limit found live (Codex 0.173.0, Windows):** in read-only mode a file write was blocked ("rejected: blocked by policy") and shell reads were rejected too. So Codex cannot read your workspace in this setup. Use **Explicit** context (attach files) for Codex. There is no flag that turns Codex tools off, so Codex "no tools" is reported as not enforced; the read-only sandbox and an empty scratch folder are what limit it.
- Codex reasoning text is not shown.

### GitHub Copilot CLI (partly verified)

- Command shape: `copilot -s --no-ask-user --no-custom-instructions --disable-builtin-mcps --no-auto-update --stream off --allow-all-tools --available-tools "" -p <prompt>` (read-only uses `--deny-tool` entries instead).
- **Why `--allow-all-tools` appears:** non-interactive mode will not start without it. It is paired with an allow list or deny list so the real limit comes from `--available-tools` / `--deny-tool`. Those lists are documented but could not be exercised here because the CLI is not signed in. This is the only "approve everything" style flag the app ever uses, and only in that pairing.
- Verified live: a run without sign-in fails with "No authentication information found", and the app shows "not signed in" with the sign-in step.
- The prompt travels in the command line, so it is limited to about 28,000 characters. Longer prompts are refused with a clear message, not cut.
- Output is plain text. No token, cost or tool data is shown.
- Write mode is blocked unless you allow unrestricted agents.
- Sign-in state cannot be read from its config file, so it is shown as "unknown" until a run says otherwise.

### PI Agent (verified, 1.9.1)

- Command shape: `pi --mode json --no-session --no-tools | --tools read,grep,find,ls[,edit,write] [--model …] -- "<message>"`. Install (not done by this app): `npm i -g --ignore-scripts @earendil-works/pi-coding-agent`.
- Events (session header, `message_update` text deltas, `tool_execution_start/end`, `agent_settled`) come from the official docs. Checked live on 1.9.1 (2026-12-11): `pi --mode json --no-session --no-tools --no-mcp` starts, prints these events and ends with `agent_settled`. With a provider set up (OpenRouter, key from an environment variable) PI answered through the Studio window, and its token and cost figures were shown. PI picks a default model and provider; set them in PI's own settings, with `pi auth login <provider>`, or in the Model field. Without a provider, a run stops at PI's own "base URL is required" error, which the extension shows as the failure reason.
- PI has no sandbox: its edit, write and bash tools run with your user rights. Implementation mode is blocked unless you allow unrestricted agents.

### Grok CLI (verified, 2.0.15)

- Command shape: `grok -p --output-format streaming-json --no-memory --no-subagents [--tools … --deny … --disable-web-search] [--model …]`, prompt on standard input (no length limit). Install and sign in yourself: `grok login` (or `grok login --device-code`), or set `XAI_API_KEY`. The installer puts the program in `~/.grok/bin`; the app looks there as well as on PATH.
- Output: one JSON object per line: `text` deltas, `tool_call` / `tool_call_update`, `usage`, and a final `end` line with the stop reason, session id and token totals. Reasoning (`thought`) lines are not shown. No cost figure is reported.
- Access levels, all checked live:
  - read-only → `--tools read_file,list_dir,grep,glob` plus `--deny write --deny search_replace --deny run_terminal_command`. A write and a shell command were refused by both layers, and the read worked.
  - no tools → there is no flag for it. The app keeps only `todo_write` (a task list) and denies the rest. `search_tool` and `use_tool`, which reach MCP servers, are not removed.
  - implementation → blocked unless you allow unrestricted agents. Headless Grok approves every tool call it is allowed, and `--sandbox enabled` printed "no sandbox enforcement for this platform" on Windows, so nothing limited a write outside the folder.
- "Sign-in" is read with `grok whoami` (only the yes/no part is kept, never the account name). `XAI_API_KEY` in the environment also counts.
- Where the data goes depends on how you signed in. The test account is signed in through cursor.com, so prompts go to Cursor's service, which then serves the model. The confirmation dialog names this.
- Grok sessions are saved under `~/.grok`; no flag to stop that was found. `--no-memory` keeps the run out of Grok's cross-session memory.
- One run is slower and larger than the other agents because Grok sends a big built-in prompt (about 15,000 input tokens for the word "pong"; 29–33 s in the five-agent test run against 4–21 s for the others).

### Custom CLI agent

- Defined in the `aiCompareStudio.customAgents` setting (machine scope). Fields are checked with a schema; bad entries are listed on the Agents page and ignored.
- A custom agent is **executable configuration**: it runs a program with your prompts. It does nothing until you review the exact command on the Agents page and press **Review and trust**. The trust is tied to a hash of the configuration; any change removes it.
- It gets a minimal environment plus only the variable names listed in `envRefs`.
- Under the strict policy it is blocked from read-only and no-tools runs unless you set `attestedReadOnly` (your statement, not something the app can check). It is never allowed to write unless you allow unrestricted agents.

## Planned providers

Azure AI Foundry agents, Azure OpenAI, Ollama, MCP servers and remote agents have an extension point (the `ProviderAdapter` interface) but no code. See [azure-roadmap.md](azure-roadmap.md).

## Sign-in state shown by the studio

- **Ready** means the CLI itself reported a signed-in account (Claude Code, Codex) or a run produced an answer in this session.
- **Unverified** means the CLI is installed but cannot report its sign-in without sending a request (GitHub Copilot CLI, PI Agent, custom agents). The agent can still be run. It turns Ready after a successful run or "Test connection" (which sends one short prompt and uses a small amount of quota), and turns "needs-setup" if a run is rejected as not signed in. The extension never reads the credential store or token files to decide this.
