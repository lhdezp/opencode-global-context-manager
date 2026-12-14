/**
 * Renders stored contexts into the compact text that is injected into a session
 * or returned by the read tool. Every entry respects a byte budget so a large
 * context can never blow up prompt size.
 */

import type { ContextStats, ItemRecord } from "./db"
import { approxTokens, byteLength, oneLine, plural, truncateBytes } from "./text"

export interface RenderContextInput {
  name: string
  description: string
  summary: string
  notes: readonly Pick<ItemRecord, "content" | "createdAt">[]
  maxBytes: number
  maxNoteBytes: number
}

export interface RenderedContext {
  content: string
  omittedNotes: number
  truncated: boolean
  tokens: number
}

const NOTE_MARK = "_(notas anteriores omitidas; usa global_contexts_read)_"

export function renderContext(input: RenderContextInput): RenderedContext {
  const header = buildHeader(input.name, input.description)
  const headerBytes = byteLength(header)

  // Reserve a minimum for the summary so notes cannot starve it.
  const summaryReserve = 200
  const noteBudget = Math.max(
    0,
    Math.min(input.maxNoteBytes, input.maxBytes - headerBytes - summaryReserve, input.maxBytes),
  )

  let selected: string[] = []
  let omittedNotes = 0
  let usedNoteBytes = 0
  for (let index = input.notes.length - 1; index >= 0; index -= 1) {
    const note = input.notes[index]
    if (!note) continue
    const text = note.content.trim()
    if (!text) continue
    const block = `**${formatNoteDate(note.createdAt)}**\n${text}`
    const cost = byteLength(block) + 2
    if (usedNoteBytes + cost > noteBudget) {
      omittedNotes = index + 1
      break
    }
    selected.push(block)
    usedNoteBytes += cost
  }
  selected.reverse()

  // One oversized note should still be readable, truncated, instead of dropped.
  if (selected.length === 0 && noteBudget > 120) {
    const newest = [...input.notes].reverse().find((note) => note.content.trim())
    if (newest) {
      selected = [`**${formatNoteDate(newest.createdAt)}**\n${truncateBytes(newest.content.trim(), noteBudget - 40, "…")}`]
      omittedNotes = Math.max(0, input.notes.length - 1)
    }
  }

  let notesSection = buildNotesSection(selected, omittedNotes)
  let summaryLabel = "## Resumen\n"
  let available = input.maxBytes - headerBytes - byteLength(notesSection) - byteLength(summaryLabel)

  if (available < 80 && notesSection) {
    // Prefer keeping a useful summary over the notes section.
    omittedNotes = Math.max(omittedNotes, input.notes.length)
    notesSection = ""
    selected = []
    available = input.maxBytes - headerBytes - byteLength(summaryLabel)
  }

  let summary = input.summary.trim()
  let truncated = false
  if (!summary) {
    summary = "_(sin resumen todavía)_"
  } else if (byteLength(summary) > available) {
    summary = truncateBytes(summary, Math.max(80, available), "…")
    truncated = true
  }

  let content = `${header}${summaryLabel}${summary}\n${notesSection ? `\n${notesSection}` : ""}`

  if (byteLength(content) > input.maxBytes) {
    content = truncateBytes(content, input.maxBytes)
    truncated = true
  }

  return {
    content,
    omittedNotes,
    truncated,
    tokens: approxTokens(content),
  }
}

function buildHeader(name: string, description: string): string {
  let header = `# Contexto global: ${name}\n`
  if (description.trim()) header += `_${oneLine(description, 240)}_\n`
  return `${header}\n`
}

function buildNotesSection(selected: readonly string[], omitted: number): string {
  if (selected.length === 0 && omitted === 0) return ""
  let section = ""
  if (selected.length > 0) section += `## Notas\n${selected.join("\n\n")}\n`
  if (omitted > 0) section += `${section ? "\n" : ""}${NOTE_MARK}\n`
  return section
}

function formatNoteDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

export interface IndexEntry {
  name: string
  description: string
}

export interface IndexOptions {
  maxBytes: number
  maxEntries: number
}

const INDEX_FOOTER = "Usa /use-context <nombre> o la herramienta global_contexts_read."

export function renderIndex(entries: readonly IndexEntry[], options: IndexOptions): string {
  if (entries.length === 0 || options.maxBytes <= 0 || options.maxEntries <= 0) return ""

  const footer = `\n${INDEX_FOOTER}\n`
  const footerBytes = byteLength(footer)
  const limit = Math.max(0, options.maxBytes - byteLength("# Contextos globales disponibles\n") - footerBytes)

  const lines: string[] = []
  let used = 0
  let listed = 0
  for (const entry of entries) {
    if (listed >= options.maxEntries) break
    const description = entry.description.trim() ? `: ${oneLine(entry.description, 120)}` : ""
    const line = `- ${entry.name}${description}\n`
    const cost = byteLength(line)
    if (used + cost > limit) break
    lines.push(line)
    used += cost
    listed += 1
  }

  if (lines.length === 0) return ""
  const remaining = entries.length - listed
  let body = `# Contextos globales disponibles\n${lines.join("")}`
  if (remaining > 0) body += `- y ${remaining} más (usa /contexts)\n`
  body += footer
  return truncateBytes(body, options.maxBytes)
}

export function fitEntryValue(value: string, limit: number): string {
  if (byteLength(JSON.stringify(value)) <= limit) return value
  let current = value
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const bytes = byteLength(JSON.stringify(current))
    if (bytes <= limit) return current
    const ratio = (limit / bytes) * 0.9
    const target = Math.max(0, Math.floor(byteLength(current) * ratio))
    current = truncateBytes(current, target, "…")
  }
  return current
}

export function contextListLine(context: ContextStats, inUse: boolean): string {
  const tokens = approxTokens(context.summary)
  const parts = [
    context.name,
    plural(context.mergeCount, "resumen", "resúmenes"),
    plural(context.noteCount, "nota", "notas"),
    `~${tokens} tok`,
    new Date(context.updatedAt).toISOString().slice(0, 10),
  ]
  if (inUse) parts.push("en uso")
  return `- ${parts.join(" · ")}`
}
