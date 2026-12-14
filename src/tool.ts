import type { Plugin } from "@opencode/plugin"

import type { Config } from "./config"
import type { ItemRecord, Store } from "./db"
import { renderContext, renderIndex } from "./render"
import { approxTokens, formatDate, normalizeName, truncateBytes } from "./text"

interface ToolInput {
  name?: unknown
  query?: unknown
  history?: unknown
  limit?: unknown
}

interface ToolDeps {
  config: Config
  store: Store
}

const DESCRIPTION = [
  "Lee un contexto global guardado (resumen consolidado + notas).",
  "Sin 'name' lista los contextos disponibles.",
  "Con 'query' busca solo las entradas que coinciden; con 'history' devuelve las entradas crudas.",
].join(" ")

const INPUT_SCHEMA = {
  type: "object",
  properties: {
    name: { type: "string", description: "Nombre del contexto. Omitelo para listar los disponibles." },
    query: { type: "string", description: "Texto a buscar dentro del contexto." },
    history: { type: "boolean", description: "Devuelve las entradas crudas en vez del resumen consolidado." },
    limit: { type: "integer", minimum: 1, maximum: 50, description: "Máximo de entradas a devolver (por defecto 5)." },
  },
  additionalProperties: false,
} as const

export async function registerTool(ctx: Plugin.Context, deps: ToolDeps): Promise<void> {
  await ctx.tool.transform((editor) => {
    editor.add({
      name: "global_contexts_read",
      description: DESCRIPTION,
      input: INPUT_SCHEMA,
      execute: async (raw) => {
        const input = (raw ?? {}) as ToolInput
        const name = typeof input.name === "string" ? normalizeName(input.name) : undefined
        const list = deps.store.list()

        if (!name) {
          if (list.length === 0) {
            return {
              content: "No hay contextos globales guardados.",
              metadata: { contexts: 0 },
            }
          }
          const index = renderIndex(list, { maxBytes: 4_000, maxEntries: 50 })
          return {
            content: index || `# Contextos globales (${list.length})\n\n${list.map((entry) => `- ${entry.name}`).join("\n")}`,
            metadata: { contexts: list.length, names: list.map((entry) => entry.name) },
          }
        }

        const context = deps.store.find(name)
        if (!context) {
          return {
            content: `No existe el contexto global «${name}». Disponibles: ${
              list.map((entry) => entry.name).join(", ") || "ninguno"
            }.`,
            metadata: { found: false, name },
          }
        }

        const query = typeof input.query === "string" ? input.query.trim() : ""
        const limit = clampLimit(input.limit)
        const history = input.history === true

        if (query) {
          const matches = deps.store.search(context.id, query, limit)
          return {
            content: renderMatches(name, query, matches),
            metadata: { name, query, matches: matches.length, mode: "search" },
          }
        }

        if (history) {
          const items = deps.store.allItems(context.id, limit)
          return {
            content: renderItems(name, items),
            metadata: { name, items: items.length, mode: "history" },
          }
        }

        const budget = Math.min(48_000, Math.max(8_000, deps.config.state.maxBytes * 4))
        const rendered = renderContext({
          name: context.name,
          description: context.description,
          summary: context.summary,
          notes: deps.store.notes(context.id),
          maxBytes: budget,
          maxNoteBytes: Math.min(budget * 2, 24_000),
        })

        const footer = rendered.truncated
          ? "\n\n_(contenido truncado; usa query o history para el resto)_"
          : ""
        return {
          content: `${rendered.content}${footer}`,
          metadata: {
            name,
            mode: "context",
            tokens: approxTokens(rendered.content),
            notes: deps.store.notes(context.id).length,
            truncated: rendered.truncated,
          },
        }
      },
    })
  })
}

function clampLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 5
  return Math.min(50, Math.max(1, Math.trunc(value)))
}

function renderMatches(name: string, query: string, matches: readonly ItemRecord[]): string {
  if (matches.length === 0) return `Sin coincidencias para «${query}» en el contexto «${name}».`
  const blocks = matches.map(
    (item) =>
      `### ${item.kind} · ${formatDate(item.createdAt)} · #${item.id}\n${truncateBytes(item.content.trim(), 1_500)}`,
  )
  return `# ${name} · coincidencias para «${query}»\n\n${blocks.join("\n\n")}`
}

function renderItems(name: string, items: readonly ItemRecord[]): string {
  if (items.length === 0) return `El contexto «${name}» no tiene entradas.`
  const blocks = items.map(
    (item) =>
      `### ${item.kind} · ${formatDate(item.createdAt)} · #${item.id}\n${truncateBytes(item.content.trim(), 1_500)}`,
  )
  return `# ${name} · historial (${items.length})\n\n${blocks.join("\n\n")}`
}
