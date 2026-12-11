# AI Compare Studio

A VS Code extension that sends **one prompt to several AI agent command-line tools at the same time**, streams their answers side by side, and then helps you compare, cross-review, score and merge them. It is local first: it has no server, no telemetry and makes no network calls of its own.

> Status: version 0.1.0, built and tested on Windows 11 with VS Code 1.150. Claude Code, OpenAI Codex, GitHub Copilot CLI, PI Agent and Grok CLI were each run live through the Studio with small prompts. Implementation mode (agents writing code in worktrees) was not run with real agents. See [provider capabilities](docs/provider-capabilities.md) for the exact status of each.

## What it does

- **Compare responses**: the same prompt goes to Claude Code, OpenAI Codex, GitHub Copilot CLI, PI Agent, Grok CLI and any custom command-line agent you trust. Every run records the exact text sent and its hash, so you can prove the agents got the same prompt.
- **Compare implementations**: each agent works in its own Git worktree from the same commit. You compare diffs and optional verify-command results. Nothing is merged, pushed or deleted for you.
- **Cross review**: agents review each other's answers.
- **AI judge**: a rubric with weights that total 100, blind and shuffled by default. The judge only gives scores per criterion; the extension calculates the weighted total.
- **Consolidate**: one agent merges the answers; a predefined workflow ends with your approval.
- Streaming panels, five layouts, resizable columns, synchronized scrolling, VS Code themes, a session history, export to Markdown, JSON and HTML, and a prompt library with 14 templates.

## Install (local build)

```powershell
npm install
npm run build
npm run package        # runs vsce package with the flags this project needs
code --install-extension ai-compare-studio-0.1.0.vsix
```

Then reload the VS Code window. The extension is not published to any marketplace.

## First use

1. Install and sign in to at least one agent tool yourself (for example `claude auth login` or `codex login`).
2. Open a folder, trust it, and press **Ctrl+Alt+C** (or click the AI Compare icon in the Activity Bar).
3. Write a prompt, tick two agents, press **Run All**, and approve the data-sharing dialog.

Read the [user guide](docs/user-guide.md) for the details.

## Safety in one paragraph

Programs start with argument arrays and no shell. No "approve everything" flags are used by default. Sign-in tokens are never read. Before data is sent, a dialog names who receives it. Read-only is **not** a sandbox, and the extension says per agent what each tool does and does not enforce; if a limit cannot be enforced, the run is blocked (strict policy, the default) or you confirm it first (standard policy). Sensitive files (`.env`, keys, credential folders, Terraform state) are never attached, secret-looking text is redacted, and the Webview runs under a strict Content Security Policy. Read [docs/security.md](docs/security.md) for the full list, including the limits.

## Documents

| Document                                                  | Contents                                                      |
| --------------------------------------------------------- | ------------------------------------------------------------- |
| [User guide](docs/user-guide.md)                          | How to use every part of the extension                        |
| [Provider capabilities](docs/provider-capabilities.md)    | What each agent tool can and cannot do, and what was verified |
| [Security](docs/security.md)                              | Threat handling, data flow, limits                            |
| [Architecture](docs/architecture.md)                      | Layers, a run step by step, storage                           |
| [Troubleshooting](docs/troubleshooting.md)                | Symptoms and fixes                                            |
| [Azure roadmap](docs/azure-roadmap.md)                    | Planned providers (not built)                                 |
| [Live smoke results](docs/live-smoke-results.md)          | Real runs of the installed tools                              |
| [Feature status](docs/feature-status.md)                  | What is done, partly done and not done                        |
| [Changelog](CHANGELOG.md), [Security policy](SECURITY.md) |                                                               |

## Develop

```powershell
npm run typecheck      # extension and Webview
npm run lint
npm run format:check
npm test               # unit and integration tests (mock command-line programs, no real agents)
npm run build          # Webview (Vite) and extension (esbuild)
npm run test:ui        # headless Chrome check of the built Webview (needs Chrome or Edge)
npm run test:e2e       # starts a separate VS Code with the extension loaded
npm run test:vscode-ui # drives a separate VS Code window with keyboard and mouse (Playwright over CDP), 28 checks with mock agents; add --live (npm run test:vscode-ui -- --live) to use the real, signed-in agents (small prompts, uses quota or credits)
$env:LIVE = "1"; npx vitest run tests/live   # real agents, tiny prompts, uses a little quota
```

Tests that start agents use mock programs in `tests/fixtures/`; parser tests use real captured output with personal data removed. The live tests are skipped unless `LIVE=1`.

## Licence

MIT. See [LICENSE](LICENSE).
