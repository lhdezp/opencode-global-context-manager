/**
 * Small text helpers shared by commands, rendering and summarization.
 * No dependencies on the OpenCode runtime so they are easy to unit test.
 */

const RESERVED_NAMES = new Set([
  "rm",
  "delete",
  "restore",
  "purge",
  "trash",
  "list",
  "history",
  "mode",
  "help",
  "desc",
  "describe",
  "index",
  "add",
])

const NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/

/**
 * Normalizes a user supplied context name into a stable slug.
 *
 * `Proyecto  X` becomes `proyecto-x`; invalid characters are removed. Returns
 * undefined when nothing usable remains or the name is a reserved subcommand.
 */
export function normalizeName(input: string): string | undefined {
  const slug = input
    .trim()
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9._-]/g, "")
    .replace(/-{2,}/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 64)
    .replace(/[._-]+$/, "")
  if (!slug || RESERVED_NAMES.has(slug) || !NAME_PATTERN.test(slug)) return undefined
  return slug
}

export function isReservedName(name: string): boolean {
  return RESERVED_NAMES.has(name)
}

export function splitFirstWord(input: string): [string, string] {
  const trimmed = input.trim()
  if (!trimmed) return ["", ""]
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed)
  if (!match) return [trimmed, ""]
  return [match[1] ?? "", (match[2] ?? "").trim()]
}

const encoder = new TextEncoder()

export function byteLength(text: string): number {
  return encoder.encode(text).length
}

/** Truncates to a UTF-8 byte budget without splitting a code point. */
export function truncateBytes(text: string, maxBytes: number, marker = "…"): string {
  if (maxBytes <= 0) return ""
  if (byteLength(text) <= maxBytes) return text
  const markerBytes = byteLength(marker)
  const budget = Math.max(0, maxBytes - markerBytes)
  const bytes = encoder.encode(text)
  let out = new TextDecoder().decode(bytes.subarray(0, budget))
  // A truncated multi-byte sequence decodes to U+FFFD at the end; drop it.
  out = out.replace(/\uFFFD+$/u, "")
  return out + marker
}

/** Hard-clears the outer Markdown fence models sometimes add around a whole answer. */
export function stripOuterFence(text: string): string {
  const trimmed = text.trim()
  if (!trimmed.startsWith("```")) return trimmed
  const firstNewline = trimmed.indexOf("\n")
  if (firstNewline === -1) return trimmed
  if (!trimmed.endsWith("```")) return trimmed
  return trimmed.slice(firstNewline + 1, -3).trim()
}

/** Keeps at most `maxWords` words and marks the cut. */
export function clampWords(text: string, maxWords: number): string {
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (words.length <= maxWords) return text.trim()
  return `${words.slice(0, maxWords).join(" ")}\n\n_(resumen truncado por presupuesto)_`
}

export function approxTokens(text: string): number {
  return Math.ceil([...text].length / 4)
}

export function oneLine(text: string, maxChars: number): string {
  const flattened = text.replace(/\s+/g, " ").trim()
  if (maxChars <= 0) return ""
  const chars = [...flattened]
  if (chars.length <= maxChars) return flattened
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join("")}…`
}

export function formatDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

export function formatDateTime(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16).replace("T", " ")
}

export function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 ? singular : pluralForm}`
}

/** Collapses runs of blank lines so model output stays compact. */
export function compactMarkdown(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}
