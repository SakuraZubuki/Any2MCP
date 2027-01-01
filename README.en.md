# ![Any2MCP](docs/images/any2mcp.webp)

[简体中文](README.md) · [Quick start](#run-the-local-demo) · [v0.79.1](https://github.com/SakuraZubuki/Any2MCP/releases/tag/v0.79.1) · [Apache-2.0](LICENSE)

**Turn an application action into an MCP tool your agent can call.** For example, show one agent how to add a track to a playlist. Give another agent a tool that can only add tracks to the playlist you chose.

![Open author.json to read examples, check bindings with a2m_plan, review the plan, publish it with a2m_publish, then connect a client using mcp.json.](docs/images/workflow.en.svg)

Any2MCP is a developer prototype for the Model Context Protocol (MCP). Start with an application you are authorized to use and a documented command, an observable window, or a trusted adapter. Verify each operation separately. Automatic support for arbitrary applications remains a long-term goal.

## Run the local demo

Use Node.js 20.19 or newer, npm, and a POSIX shell. The first installation needs access to npm dependencies or a populated cache. The demo runs locally without an AI model, browser, music account, or calendar account.

```sh
mkdir any2mcp-demo && cd any2mcp-demo
# Install into this directory and keep it for the lifetime of the server.
npm init -y
npm install --ignore-scripts --no-audit --no-fund https://github.com/SakuraZubuki/Any2MCP/releases/download/v0.79.1/any2mcp-0.79.1-14b5373a7517.tgz
CLI=./node_modules/.bin/any2mcp
"$CLI" --version
"$CLI" app-kit init --demo --out lab
"$CLI" app-kit build lab
```

Expect version `0.79.1`. The [release](https://github.com/SakuraZubuki/Any2MCP/releases/tag/v0.79.1) includes `SHA256SUMS` for the package. Use a fresh output directory for each new workspace.

1. Find `config` in the last command's output. It points to `lab/service-…/mcp.json`. Import its `mcpServers.app` entry into an MCP client that supports stdio. Keep the installation and workspace in place because the configuration uses absolute paths.
2. List the tools. Expect `like_track`, `add_to_playlist`, `start_meeting`, and `schedule_meeting`. These four demo tools write local files under `lab`. Some tool descriptions are in Chinese.

### Verify a playlist write

![Adding track42 to rainy requires approval. After the verified write, replaying the request returns the same record ID.](docs/images/playlist.svg)

Call `add_to_playlist` with the following arguments.

```json
{
  "playlistId": "rainy",
  "trackId": "track42",
  "requestId": "playlist-demo-0001"
}
```

The first call returns `approval_required`. Copy the **`request` digest** from the result into `REQUEST` below. Keep the human approval step outside the agent's session.

```sh
REQUEST='replace-with-the-returned-request-digest'
"$CLI" app-kit review lab "$REQUEST"
```

Inspect `lab/adapter.mjs` and check that `playlist_id` is `rainy` and `song_id` is `track42`. If you approve, run the next command.

```sh
"$CLI" app-kit review lab "$REQUEST" --confirm-write
```

Repeat the exact MCP call. A successful write and read-back return `verified` with a record ID. Reconnect and send the same call again. Expect `prior_confirmation` with the same ID and only one `lab/demo-*.json` file. If a real application returns `APP_KIT_OUTCOME_UNKNOWN`, inspect its state before retrying. A new request ID could cause a second write.

## Build a tool with your own agent

The demo also creates `lab/author.json`. Load this **authoring server** in a separate client session. It lets an agent inspect examples, plan tools, and publish a local server configuration. Try this prompt.

> Use a2m_catalog to inspect the examples. Expose just the action that adds a track to a playlist. Name the tool save_to_mix and its arguments song and mix. Pass all examples to a2m_plan and show me the bindings. Wait for my approval before using a2m_publish with the same plan.

Give the resulting `mcp.json` to the agent that will use the tool. Check that it sees only `save_to_mix`. Review the bindings in `report.json`. A successful plan establishes the parameter mapping. Check the application's actual behavior separately.

### Connect a real application

Start with a trusted CLI that can list records and add one record at a time. For example, in an isolated Linux environment with Calibre installed, select its executable.

```sh
"$CLI" app-kit inspect /usr/bin/calibredb --out studio
```

1. Connect the returned `author.json`. Supply the relevant command help and synthetic examples to your agent. Ask it to use `a2m_catalog` and `a2m_draft` to propose a read command and 3–12 varied examples of the write command. Reserve the last example for validation.
2. `read` is used internally for verification. If users need a query tool, request `lookup` separately and check its fields under `proposedTools`. A null `lookup` means no query tool was proposed.
3. Set `RECIPE` to the returned draft path and preview the commands.

```sh
"$CLI" app-kit record "$RECIPE" --out learned-app
```

Review the binary, arguments, read scope, and every proposed change. **Recording makes real writes that persist.** Use a disposable application profile, synthetic data, and an isolated environment. For a write-only recipe, set `APPROVAL` to the preview's `approval` value and proceed only if the trials are acceptable.

```sh
"$CLI" app-kit record "$RECIPE" --out learned-app --approve "$APPROVAL" --confirm-trials
"$CLI" app-kit build learned-app
```

For a recipe that includes a query tool, also review the exposed data and add `--confirm-lookup` to the confirmation command. The build exposes all recorded operations. Use the authoring server to publish a narrower set. Review subsequent writes against `learned-app` instead of `lab`.

File queues require distinct paths, a fixed directory, and an explicit file list. Use `--pin-inputs` on both recording commands. Applications that need a running instance can use `--prepare-home` to reserve the workspace before launch. See the [recording guide in Chinese](docs/installation.md) for the full constraints.

## What has been tested

| Path | Evidence and limits |
| --- | --- |
| Command-line applications | The 0.79.0 trial appended two new inputs each to cmus, Quod Libet, and GNU tar in isolation. Only cmus was new to the test. Each authoring agent needed a reminder to expose a query tool. Read-back, replay, and rejection of an unlisted file were checked. |
| Agent authoring | With the 0.79.1 guidance, all three fresh drafts included a query tool. All three descriptions incorrectly promised support for duplicate paths. This follow-up tested drafts only. Review generated descriptions before use. |
| Desktop applications | [Examples](docs/desktop/desktop-live.md) cover selected Linux windows and macOS applications. Live tests may require a graphical session, accessibility permissions, or a prepared Docker image. |
| Websites | [Local page experiments](docs/web/explore.md) use authorized offline copies and a compatible browser. They do not establish coverage of arbitrary live sites. |
| Account integrations | The [Tencent Meeting example](examples/app-kit/tmeet.mjs) and [NetEase Cloud Music template](examples/app-kit/ncm.mjs) are disabled by default. Neither has been verified against a live account. |

Adapters run with your local user privileges. Keep credentials and private records out of examples, logs, and prompts. An agent with shell access could also run the approval command. Separate its permissions from the operator's when approval matters. Verification can only cover the state returned by the selected queries. Revalidate after changing application versions or interfaces.

## Build from source

From the repository root, run the following commands.

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js --help
npm run verify
```

`npm run verify` runs formatting, documentation, compilation, and selected regression checks. Some tests depend on the host platform. Use `npm run test:package` to test the packaged CLI and `npm run pack:local` to create a local archive.

Further reading in Chinese includes the [validation results](docs/validation.md), [architecture](docs/design.md), and [roadmap](docs/roadmap.md).

## License

Any2MCP is licensed under the [Apache License 2.0](LICENSE). Third-party dependencies retain their own licenses.
