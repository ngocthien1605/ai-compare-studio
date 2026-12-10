# Azure and other provider roadmap

**Status: planned. No Azure code exists in this version. Nothing here creates cloud resources or costs money.** The extension does not call any Azure service today.

## What exists to build on

- The `ProviderAdapter` interface (`src/providers/base.ts`): detection, capabilities, building an execution request, parsing events. Adapters state their own limits, and the orchestrator and UI read them, so a new provider does not need changes elsewhere.
- Today every adapter starts a local command-line program. A remote adapter would call an HTTP API instead of starting a process, so the interface needs one new kind of request ("HTTP stream") next to the current "process" request. That is the main design step.

## Candidates

| Provider                    | How it could fit                                                                                                                             | What must be decided first                                                                                                                           |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Azure AI Foundry agents** | A remote adapter that creates a thread, runs an agent, streams the answer. Capabilities (tools, files) come from the agent's definition.     | Authentication: use Microsoft sign-in through VS Code's built-in authentication provider, not stored keys. Which endpoint and project. Cost display. |
| **Azure OpenAI**            | A remote adapter for chat completions with a deployment name. No tools, so it fits "no-tools" and Explicit context naturally.                | Endpoint, deployment names, API version, key-less auth with Entra ID. Quota and region limits.                                                       |
| **Ollama (local models)**   | HTTP to `localhost:11434`. No data leaves the machine, so the data-sharing dialog would say so.                                              | Model list and pull are Ollama's job; the adapter would only list installed models.                                                                  |
| **MCP servers**             | Not a "model" provider. Better as tools the agent CLIs already support. A separate design is needed before offering MCP in the compare flow. | Which servers, trust and per-server approval.                                                                                                        |
| **Remote agents**           | An HTTP adapter with a user-supplied endpoint.                                                                                               | Strong disclosure: customer code goes to a third party the extension cannot describe. Explicit trust like custom agents.                             |

## Rules that carry over

1. Explicit approval before the first send to each provider, naming the party that receives the data.
2. No stored secrets in settings. Use VS Code's authentication providers or SecretStorage with the user's explicit action.
3. No provisioning of cloud resources by the extension. It uses resources the user already has.
4. Capability honesty: an adapter must say which limits it enforces and which it does not.
5. The same "identical prompt, recorded transformations" rule for every provider.

## Not done on purpose

No Azure resources were created, no Azure CLI or Foundry commands were run, and no paid API call was made while building this version.
