import type { Plugin } from "@opencode/plugin"

import { limits, type Config } from "./config"
import type { Store } from "./db"
import { fitEntryValue, renderContext, renderIndex } from "./render"
import { errorText } from "./feedback"

export const INDEX_KEY = "global.contexts.index"
export const CONTEXT_PREFIX = "global.contexts."

export function contextKey(name: string): string {
  return `${CONTEXT_PREFIX}${name}`
}

/**
 * Keeps the session's instruction entries in sync with the SQLite state:
 * - refreshes the compact index when the catalog changes;
 * - refreshes contexts attached with /use-context;
 * - removes entries for deleted contexts.
 *
 * The version guard makes the common case a single integer read, and entry
 * writes are skipped when the rendered value is unchanged.
 */
export class SessionSync {
  private seen = new Map<string, number>()

  constructor(
    private readonly store: Store,
    private readonly config: Config,
  ) {}

  async sync(ctx: Plugin.Context, sessionID: string, options: { force?: boolean } = {}): Promise<void> {
    const version = this.store.dataVersion()
    if (!options.force && this.seen.get(sessionID) === version) return

    let entries: readonly { key: string; value: unknown }[]
    try {
      entries = await ctx.session.instructions.entry.list({ sessionID })
    } catch (error) {
      console.warn("[global-contexts] no se pudieron leer las entradas de la sesión", errorText(error))
      return
    }

    await this.syncIndex(ctx, sessionID, entries)
    await this.syncContexts(ctx, sessionID, entries)

    this.seen.set(sessionID, version)
  }

  private async syncIndex(
    ctx: Plugin.Context,
    sessionID: string,
    entries: readonly { key: string; value: unknown }[],
  ): Promise<void> {
    const current = entries.find((entry) => entry.key === INDEX_KEY)

    if (!this.config.index.enabled) {
      if (current) await this.remove(ctx, sessionID, INDEX_KEY)
      return
    }

    const content = renderIndex(this.store.list(), this.config.index)
    if (!content) {
      if (current) await this.remove(ctx, sessionID, INDEX_KEY)
      return
    }
    if (current?.value === content) return
    await this.put(ctx, sessionID, INDEX_KEY, content)
  }

  private async syncContexts(
    ctx: Plugin.Context,
    sessionID: string,
    entries: readonly { key: string; value: unknown }[],
  ): Promise<void> {
    for (const entry of entries) {
      if (entry.key === INDEX_KEY || !entry.key.startsWith(CONTEXT_PREFIX)) continue
      const name = entry.key.slice(CONTEXT_PREFIX.length)
      const context = this.store.find(name)
      if (!context) {
        await this.remove(ctx, sessionID, entry.key)
        continue
      }
      const rendered = this.render(context)
      if (entry.value === rendered) continue
      await this.put(ctx, sessionID, entry.key, rendered)
    }
  }

  render(context: { id: number; name: string; description: string; summary: string }): string {
    const content = renderContext({
      name: context.name,
      description: context.description,
      summary: context.summary,
      notes: this.store.notes(context.id),
      maxBytes: this.config.state.maxBytes,
      maxNoteBytes: this.config.state.maxNoteBytes,
    }).content
    return fitEntryValue(content, limits.entryBytes)
  }

  private async put(ctx: Plugin.Context, sessionID: string, key: string, value: string): Promise<void> {
    try {
      await ctx.session.instructions.entry.put({ sessionID, key, value })
    } catch (error) {
      console.warn(`[global-contexts] no se pudo escribir la entrada ${key}`, errorText(error))
    }
  }

  private async remove(ctx: Plugin.Context, sessionID: string, key: string): Promise<void> {
    try {
      await ctx.session.instructions.entry.remove({ sessionID, key })
    } catch (error) {
      console.warn(`[global-contexts] no se pudo retirar la entrada ${key}`, errorText(error))
    }
  }
}
