# opencode-global-contexts

English | [Español](./README.es.md)

An OpenCode plugin that stores persistent **global contexts** (session summaries and manual notes)
in a local SQLite database and injects them only when you ask for them. It lets you carry a
project's state across sessions without dragging the whole history around and without wasting
tokens.

- `/add-context <name>` → summarizes this session's new conversation and consolidates it into the context.
- `/add-context <name> <text>` → stores the text verbatim, with no model call (zero cost).
- `/use-context <name>` → injects the consolidated context into the session.
- `/contexts` → lists, inspects, describes, trashes, or purges contexts.
- `global_contexts_read` tool → the model can read a context on demand.

## Installation

```bash
opencode plugin add opencode-global-contexts@latest
```

That is all. There is no configuration to edit and no database to create by hand: on load the
plugin creates the SQLite file at the default path, publishes the index, and registers the commands
and the tool.

`@latest` lets OpenCode keep it updated (it checks on startup and every 24 hours). You can also pin
a version (`opencode-global-contexts@0.1.0`), or install the bare name, which stays on the version
it installed.

Check it:

```bash
opencode plugin list
```

On every startup the server log prints:

```
[global-contexts] listo · db=…/opencode/global-contexts/contexts.db · index=on · tools=on
```

To disable it without removing it, add `"-global-contexts"` to `plugins`. To remove it entirely:

```bash
opencode plugin remove opencode-global-contexts
```

## Commands

### `/add-context <name>`

Summarizes **only the new messages** since the last time you used that context in that session
(cursor per session and per context) and merges them into the previous summary (`rolling` mode). If
the generated summary is identical to the current one, nothing is stored and only the cursor moves
forward.

The summarizer is the session model; you can pick another one with `summarizer`.

### `/add-context <name> <text…>`

Adds a verbatim note. No model call, so it costs no tokens. Handy for pinning decisions, paths,
commands, or constraints that a summary might lose.

### `/use-context <name> [<name>…]`

Injects the context as a session *instruction entry*: consolidated summary plus the latest notes,
trimmed to the configured byte budget. From then on the model sees it on every turn of that session
(and only that one). `/unuse-context` removes it.

### `/contexts`

```
/contexts                      lists contexts and their approximate size
/contexts <name>               shows the content that would be injected
/contexts <name> --history     also shows the raw entries (audit)
/contexts describe <name> <description>
/contexts rm <name>            trash (recoverable)
/contexts --trash              lists the trash
/contexts restore <name>
/contexts purge <name> --yes   permanent deletion
```

## Token budget

The fixed injection is small on purpose:

- **Index** (`global.contexts.index`): names and descriptions, ~1 KB by default (≈250 tokens).
  Refresh happens only when the catalog changes.
- **Attached context**: `state.maxBytes`, 6 KB by default (≈1.5k tokens), including summary and
  notes. Notes are trimmed first; the summary has its own reserve.
- **`global_contexts_read` tool**: a 4-line description. You pay for it only when the model uses it,
  and it returns at most `state.maxBytes × 4`.

The summary is stored already trimmed to `summary.maxWords`; the full history stays in SQLite and is
never injected.

## Configuration

Every option is optional.

```json
{
  "plugins": [
    {
      "package": "opencode-global-contexts@latest",
      "options": {
        "database": "~/.local/share/opencode/global-contexts/contexts.db",
        "summarizer": { "providerID": "omniroute", "modelID": "gemini/gemini-3.8-flash" },
        "summary": {
          "language": "en",
          "maxWords": 400,
          "maxTranscriptChars": 32000,
          "includeTools": false,
          "instructions": "Custom instructions. Placeholders: {language}, {maxWords}"
        },
        "state": {
          "mode": "rolling",
          "maxBytes": 6144,
          "maxNoteBytes": 2048,
          "maxNoteCharsPerItem": 4000
        },
        "index": { "enabled": true, "maxBytes": 1024, "maxEntries": 12 },
        "tools": { "enabled": true },
        "history": { "keep": 50 },
        "notify": { "previewChars": 300 }
      }
    }
  ]
}
```

| Option | Default | Effect |
| --- | --- | --- |
| `database` | `$XDG_DATA_HOME/opencode/global-contexts/contexts.db` | SQLite path. Also `OPENCODE_GLOBAL_CONTEXTS_DB`. |
| `summarizer` | session model | Model used by `/add-context <name>`. |
| `summary.language` | `es` | Language of the generated summary. |
| `summary.maxWords` | `400` | Word cap for the stored summary. |
| `summary.maxTranscriptChars` | `32000` | Trimming of the transcript sent to the model. |
| `summary.includeTools` | `false` | Includes tool-call summaries. |
| `summary.instructions` | built-in prompt | Replaces the summarizer prompt. |
| `state.mode` | `rolling` | `rolling` consolidates; `append` accumulates independent summaries. |
| `state.maxBytes` | `6144` | Budget of the injected context. |
| `state.maxNoteBytes` | `2048` | Budget of the notes section. |
| `state.maxNoteCharsPerItem` | `4000` | Limit per verbatim note. |
| `index.enabled` | `true` | Publishes the compact index in every session. |
| `index.maxBytes` | `1024` | Index budget. |
| `index.maxEntries` | `12` | Names listed in the index. |
| `tools.enabled` | `true` | Registers `global_contexts_read`. |
| `history.keep` | `50` | Historical summaries kept per context. |
| `notify.previewChars` | `300` | Preview characters shown in the TUI. |

> Command output, notifications, and the built-in summarizer prompt are currently written in
> Spanish, and `summary.language` defaults to `es`. Set `summary.language` to `en` (or your own
> language) if you want English summaries.

## How it works

- **SQLite** (`bun:sqlite`, WAL) with `contexts`, `items`, `summary_cursors`, and `meta`. Summaries
  live in `contexts.summary` (the consolidated state); every run is audited in `items`.
- **Per-session cursor**: `/add-context` summarizes the delta since the last incorporated message,
  so repeating it neither duplicates work nor burns extra tokens.
- **Lazy sync**: a prompt hook compares a single integer (`data_version`). If nothing changed there
  is no RPC and no entry write.
- **Feedback** via `session.synthetic({ resume: false })`: visible in the TUI, does not wake the
  model or open a turn.
- **Soft delete** by default: `rm` sets `deleted_at`, `purge` deletes in cascade.
- **Search** through FTS5 when available, with `LIKE` as fallback.

## Development

```bash
pnpm install       # dev deps (bun, typescript, @types/bun)
pnpm test          # bun test
pnpm run check     # tsc --noEmit
pnpm test:watch
```

To try the local checkout, point the global config (`~/.config/opencode/opencode.json`) at the
package directory:

```json
{
  "plugins": [{ "package": "/absolute/path/to/plugin", "options": {} }]
}
```

To validate the package the way a user receives it, inspect the tarball first:

```bash
npm pack --dry-run
```

`opencode plugin add` does not accept tarballs, so for the real test publish a prerelease and
install it by tag:

```bash
npm publish --tag next
opencode plugin add opencode-global-contexts@next
```

`npm publish` uploads the tarball as-is and runs no checks, so run `pnpm run check` and `pnpm test`
before publishing whenever the dev dependencies are installed.

`pnpm-workspace.yaml` allows the install script of the `bun` package (`allowBuilds`), which provides
the runtime used by the tests. If pnpm reports ignored builds, run `pnpm approve-builds`.

Layout:

```
src/index.ts       plugin entry (id + setup)
src/config.ts      options and defaults
src/db.ts          SQLite schema and access
src/transcript.ts  conversation delta extraction
src/summary.ts     summarizer prompt and cleanup
src/render.ts      byte-budgeted rendering
src/sync.ts        per-session instruction entries
src/commands.ts    /add-context, /contexts, /use-context, /unuse-context
src/tool.ts        global_contexts_read
```

## Limitations

- OpenCode instruction entries accept up to 256 KB, but the plugin never exceeds `state.maxBytes`
  per context so the prompt does not inflate.
- There is no bulk transfer: every context is attached explicitly with `/use-context`.
- `bun:sqlite` needs the Bun runtime that OpenCode uses; it does not work on plain Node.
