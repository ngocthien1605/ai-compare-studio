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

|                            | Claude Code                                                            | OpenAI Codex                                                    | Gemini CLI                                             | GitHub Copilot CLI                                                                 | PI Agent                                                                                                      | Custom CLI                                   |
| -------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Live status                | **Verified** (2.1.341, signed in)                                      | **Verified** (0.173.0, signed in)                               | Documented, not installed                              | Installed (1.0.3), **not signed in**; only the "not signed in" error path ran live | Installed (1.9.1), **no provider signed in**; command line and event stream checked live up to the model call | Tested with mock programs only               |
| Prompt delivery            | standard input                                                         | standard input                                                  | standard input (short instruction on the command line) | command line, max ≈ 28,000 characters                                              | standard input is added to the message on the command line                                                    | your choice: stdin, argument or file         |
| Streaming                  | text as it is written                                                  | one message at a time (no token deltas)                         | text as it is written (documented)                     | none (plain text at the end)                                                       | text as it is written (documented)                                                                            | plain text or JSON lines                     |
| Tools off                  | **Verified** (`--tools ""`)                                            | Not supported (no such flag)                                    | Not supported                                          | Documented (`--available-tools ""`)                                                | Documented (`--no-tools`)                                                                                     | only if you attest it                        |
| Read-only                  | **Verified** (Read, Grep, Glob only)                                   | **Verified**: writes and shell commands are rejected on Windows | Documented (`--approval-mode plan`)                    | Documented (deny lists)                                                            | Documented (`--tools read,grep,find,ls`)                                                                      | only if you attest it                        |
| Write inside the workspace | Documented (`acceptEdits` with Read, Grep, Glob, Edit, Write; no Bash) | Documented (`-s workspace-write`)                               | Documented (`--approval-mode auto_edit`)               | **Not enforceable**: blocked unless you allow unrestricted agents                  | **No sandbox**: blocked unless you allow unrestricted agents                                                  | blocked unless you allow unrestricted agents |
| Resume a session           | Yes, when "keep provider sessions" is on                               | Yes, when "keep provider sessions" is on                        | Not used (index numbers, not ids)                      | No                                                                                 | No                                                                                                            | No                                           |
| Token usage                | Reported by the CLI                                                    | Reported by the CLI                                             | Reported (documented)                                  | Not reported                                                                       | Reported (documented)                                                                                         | Not reported                                 |
| Cost                       | API-equivalent estimate from the CLI (not a charge on a subscription)  | Not reported                                                    | Not reported                                           | Not reported                                                                       | Reported (documented)                                                                                         | Not reported                                 |
| Model list                 | Not queried; you type a model name                                     | Not queried                                                     | Not queried                                            | Not queried                                                                        | Not queried                                                                                                   | n/a                                          |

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

### Gemini CLI (documented only)

- Command shape: `gemini --output-format stream-json -p "<short instruction>"` with the real prompt on standard input; `--approval-mode plan` for read-only, `auto_edit` for writes; `-m` for a model.
- Event types (init, message with role and delta, tool_use, tool_result, error, result with stats) come from the open-source `types.ts` of gemini-cli. Not run live: Gemini CLI is not installed here and you chose to skip installing it.
- There is no documented flag that removes all tools, so "tools off" is reported as not enforced.

### GitHub Copilot CLI (partly verified)

- Command shape: `copilot -s --no-ask-user --no-custom-instructions --disable-builtin-mcps --no-auto-update --stream off --allow-all-tools --available-tools "" -p <prompt>` (read-only uses `--deny-tool` entries instead).
- **Why `--allow-all-tools` appears:** non-interactive mode will not start without it. It is paired with an allow list or deny list so the real limit comes from `--available-tools` / `--deny-tool`. Those lists are documented but could not be exercised here because the CLI is not signed in. This is the only "approve everything" style flag the app ever uses, and only in that pairing.
- Verified live: a run without sign-in fails with "No authentication information found", and the app shows "not signed in" with the sign-in step.
- The prompt travels in the command line, so it is limited to about 28,000 characters. Longer prompts are refused with a clear message, not cut.
- Output is plain text. No token, cost or tool data is shown.
- Write mode is blocked unless you allow unrestricted agents.
- Sign-in state cannot be read from its config file, so it is shown as "unknown" until a run says otherwise.

### PI Agent (installed, no provider signed in)

- Command shape: `pi --mode json --no-session --no-tools | --tools read,grep,find,ls[,edit,write] [--model …] -- "<message>"`. Install (not done by this app): `npm i -g --ignore-scripts @earendil-works/pi-coding-agent`.
- Events (session header, `message_update` text deltas, `tool_execution_start/end`, `agent_settled`) come from the official docs. Checked live on 1.9.1 (2026-12-11): `pi --mode json --no-session --no-tools --no-mcp` starts, prints these events and ends with `agent_settled`. No model provider is signed in, so no answer has been produced yet. The run stopped at PI's own "base URL is required" error, which the extension shows as the failure reason. PI picks a default model and provider; set one with `pi auth login <provider>` or the Model field.
- PI has no sandbox: its edit, write and bash tools run with your user rights. Implementation mode is blocked unless you allow unrestricted agents.

### Custom CLI agent

- Defined in the `aiCompareStudio.customAgents` setting (machine scope). Fields are checked with a schema; bad entries are listed on the Agents page and ignored.
- A custom agent is **executable configuration**: it runs a program with your prompts. It does nothing until you review the exact command on the Agents page and press **Review and trust**. The trust is tied to a hash of the configuration; any change removes it.
- It gets a minimal environment plus only the variable names listed in `envRefs`.
- Under the strict policy it is blocked from read-only and no-tools runs unless you set `attestedReadOnly` (your statement, not something the app can check). It is never allowed to write unless you allow unrestricted agents.

## Planned providers

Azure AI Foundry agents, Azure OpenAI, Ollama, MCP servers and remote agents have an extension point (the `ProviderAdapter` interface) but no code. See [azure-roadmap.md](azure-roadmap.md).

## Sign-in state shown by the studio

- **Ready** means the CLI itself reported a signed-in account (Claude Code, Codex) or a run produced an answer in this session.
- **Unverified** means the CLI is installed but cannot report its sign-in without sending a request (GitHub Copilot CLI, Gemini CLI, PI Agent, custom agents). The agent can still be run. It turns Ready after a successful run or "Test connection" (which sends one short prompt and uses a small amount of quota), and turns "needs-setup" if a run is rejected as not signed in. The extension never reads the credential store or token files to decide this.
