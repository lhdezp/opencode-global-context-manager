import { homedir } from "node:os"
import { join } from "node:path"

/**
 * User-facing configuration for the global contexts plugin.
 *
 * Defaults are tuned to keep the fixed token cost low: a small state budget per
 * context, a terse index and one on-demand tool.
 */

export type StateMode = "rolling" | "append"

export interface SummarizerRef {
  providerID: string
  modelID: string
  variant?: string
}

export interface SummaryConfig {
  language: string
  maxWords: number
  maxTranscriptChars: number
  includeTools: boolean
  instructions?: string
}

export interface StateConfig {
  mode: StateMode
  /** Byte budget for the content injected with /use-context. */
  maxBytes: number
  /** Byte budget for the notes section inside that content. */
  maxNoteBytes: number
  /** Reject individual notes larger than this many characters. */
  maxNoteCharsPerItem: number
}

export interface IndexConfig {
  enabled: boolean
  maxBytes: number
  maxEntries: number
}

export interface Config {
  database: string
  summarizer?: SummarizerRef
  summary: SummaryConfig
  state: StateConfig
  index: IndexConfig
  tools: { enabled: boolean }
  history: { keep: number }
  notify: { previewChars: number }
}

const MAX_ENTRY_BYTES = 240_000

export const limits = {
  entryBytes: MAX_ENTRY_BYTES,
} as const

export function defaultDatabasePath(): string {
  const override = process.env.OPENCODE_GLOBAL_CONTEXTS_DB?.trim()
  if (override) return expandPath(override)
  const dataHome = process.env.XDG_DATA_HOME?.trim() || join(homedir(), ".local", "share")
  return join(dataHome, "opencode", "global-contexts", "contexts.db")
}

export const defaults = {
  summary: {
    language: "es",
    maxWords: 400,
    maxTranscriptChars: 32_000,
    includeTools: false,
  },
  state: {
    mode: "rolling" as StateMode,
    maxBytes: 6_144,
    maxNoteBytes: 2_048,
    maxNoteCharsPerItem: 4_000,
  },
  index: {
    enabled: true,
    maxBytes: 1_024,
    maxEntries: 12,
  },
  tools: {
    enabled: true,
  },
  history: {
    keep: 50,
  },
  notify: {
    previewChars: 300,
  },
} as const

export interface LoadedConfig {
  config: Config
  warnings: string[]
}

export function loadConfig(options: Record<string, unknown> | undefined): LoadedConfig {
  const warnings: string[] = []
  const root = asRecord(options) ?? {}

  const database = resolveDatabase(root.database)

  const summarizer = resolveSummarizer(root.summarizer, warnings)

  const summaryInput = asRecord(root.summary) ?? {}
  const summary: SummaryConfig = {
    language: asString(summaryInput.language)?.trim().slice(0, 16) || defaults.summary.language,
    maxWords: clampNumber(summaryInput.maxWords, 60, 1_500, defaults.summary.maxWords, "summary.maxWords", warnings),
    maxTranscriptChars: clampNumber(
      summaryInput.maxTranscriptChars,
      2_000,
      200_000,
      defaults.summary.maxTranscriptChars,
      "summary.maxTranscriptChars",
      warnings,
    ),
    includeTools: asBoolean(summaryInput.includeTools, defaults.summary.includeTools, "summary.includeTools", warnings),
    instructions: asString(summaryInput.instructions)?.trim() || undefined,
  }

  const stateInput = asRecord(root.state) ?? {}
  const mode = stateInput.mode === "append" ? "append" : stateInput.mode === "rolling" ? "rolling" : defaults.state.mode
  if (stateInput.mode !== undefined && stateInput.mode !== "append" && stateInput.mode !== "rolling") {
    warnings.push(`state.mode inválido: ${String(stateInput.mode)}; se usa "${defaults.state.mode}"`)
  }
  const maxBytes = clampNumber(stateInput.maxBytes, 1_024, 200_000, defaults.state.maxBytes, "state.maxBytes", warnings)
  const maxNoteBytesInput = stateInput.maxNoteBytes ?? defaults.state.maxNoteBytes
  const maxNoteBytes = clampNumber(
    maxNoteBytesInput,
    0,
    maxBytes,
    Math.min(defaults.state.maxNoteBytes, maxBytes),
    "state.maxNoteBytes",
    warnings,
  )
  if (maxNoteBytesInput !== undefined && maxNoteBytesInput > maxBytes) {
    warnings.push(`state.maxNoteBytes (${maxNoteBytesInput}) exceeds state.maxBytes (${maxBytes}); clamped to ${maxNoteBytes}`)
  }
  const state: StateConfig = {
    mode,
    maxBytes,
    maxNoteBytes,
    maxNoteCharsPerItem: clampNumber(
      stateInput.maxNoteCharsPerItem,
      100,
      20_000,
      defaults.state.maxNoteCharsPerItem,
      "state.maxNoteCharsPerItem",
      warnings,
    ),
  }

  const indexInput = asRecord(root.index) ?? {}
  const index: IndexConfig = {
    enabled: asBoolean(indexInput.enabled, defaults.index.enabled, "index.enabled", warnings),
    maxBytes: clampNumber(indexInput.maxBytes, 0, 8_000, defaults.index.maxBytes, "index.maxBytes", warnings),
    maxEntries: clampNumber(indexInput.maxEntries, 0, 100, defaults.index.maxEntries, "index.maxEntries", warnings),
  }

  const toolsInput = asRecord(root.tools) ?? {}
  const tools = {
    enabled: asBoolean(toolsInput.enabled, defaults.tools.enabled, "tools.enabled", warnings),
  }

  const historyInput = asRecord(root.history) ?? {}
  const history = {
    keep: clampNumber(historyInput.keep, 1, 500, defaults.history.keep, "history.keep", warnings),
  }

  const notifyInput = asRecord(root.notify) ?? {}
  const notify = {
    previewChars: clampNumber(notifyInput.previewChars, 0, 4_000, defaults.notify.previewChars, "notify.previewChars", warnings),
  }

  return {
    config: {
      database,
      ...(summarizer ? { summarizer } : {}),
      summary,
      state,
      index,
      tools,
      history,
      notify,
    },
    warnings,
  }
}

function resolveDatabase(value: unknown): string {
  const raw = asString(value)?.trim()
  if (!raw) return defaultDatabasePath()
  return expandPath(raw)
}

function resolveSummarizer(value: unknown, warnings: string[]): SummarizerRef | undefined {
  const record = asRecord(value)
  if (!record) {
    if (value !== undefined) warnings.push("summarizer debe ser un objeto { providerID, modelID }")
    return undefined
  }
  const providerID = asString(record.providerID)?.trim()
  const modelID = asString(record.modelID)?.trim()
  if (!providerID || !modelID) {
    warnings.push("summarizer requiere providerID y modelID; se omite")
    return undefined
  }
  return {
    providerID,
    modelID,
    ...(asString(record.variant)?.trim() ? { variant: asString(record.variant)!.trim() } : {}),
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

function asBoolean(value: unknown, fallback: boolean, path: string, warnings: string[]): boolean {
  if (value === undefined) return fallback
  if (typeof value === "boolean") return value
  warnings.push(`${path} debe ser booleano; se usa ${fallback}`)
  return fallback
}

function clampNumber(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
  path: string,
  warnings: string[],
): number {
  if (value === undefined) return fallback
  if (typeof value !== "number" || !Number.isFinite(value)) {
    warnings.push(`${path} debe ser numérico; se usa ${fallback}`)
    return fallback
  }
  const rounded = Math.trunc(value)
  const clamped = Math.min(max, Math.max(min, rounded))
  if (clamped !== rounded) warnings.push(`${path} fuera de rango (${min}..${max}); se usa ${clamped}`)
  return clamped
}

export function expandPath(input: string): string {
  if (input === "~") return homedir()
  if (input.startsWith("~/")) return join(homedir(), input.slice(2))
  return input
}
