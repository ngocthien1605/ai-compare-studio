# Security policy

## Reporting a problem

This extension is a local project and is not published to any marketplace. If you find a security problem, open an issue in the repository where you got it, or contact the maintainer directly. Do not include real secrets, customer code or tokens in a report. A report that includes the output of **AI Compare: Run Diagnostics** is useful: that report contains no prompts, answers or credentials.

## What the extension protects, and what it does not

The full explanation is in [docs/security.md](docs/security.md). In short:

- It makes **no network requests of its own** and has **no telemetry**. Data leaves your computer only because an agent command-line tool you chose (Claude Code, Codex, Gemini, Copilot, PI or a custom one) contacts its own provider.
- It starts programs with an **argument list** and never builds a shell command string.
- It never uses an "approve everything" flag by default and never reads or copies sign-in tokens.
- **Read-only is not a sandbox.** For each agent the extension states which limits the tool itself enforces and which it does not. If a limit cannot be enforced, the run is blocked (strict policy) or you are asked first (standard policy).
- **Git worktrees isolate files only.** An agent that can run commands can still use your network, databases and credentials.

## Supported versions

Only the latest 0.x build in this repository is maintained.
