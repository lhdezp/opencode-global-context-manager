import type { SummaryConfig } from "./config"
import { clampWords, compactMarkdown, stripOuterFence } from "./text"

export const DEFAULT_INSTRUCTIONS = `Eres un asistente experto en destilar conversaciones técnicas en notas persistentes.
Mantienes un "contexto global" que se reutilizará en futuras sesiones de trabajo.

Reglas:
- Produce SOLO el Markdown del resumen; sin preámbulos, saludos ni comentarios.
- Escribe en {language}.
- Máximo {maxWords} palabras.
- En modo consolidado, fusiona el resumen previo con la conversación nueva: actualiza el estado, elimina lo obsoleto y evita repetir.
- En modo independiente, resume solo la conversación nueva, sin fusionarla.
- Conserva: objetivos, decisiones y su motivo, estado actual, pendientes, restricciones, rutas/archivos y comandos clave.
- No inventes datos que no aparezcan en la conversación.`

export interface SummaryPromptInput {
  name: string
  description: string
  previous: string
  transcript: string
  config: SummaryConfig
  mode: "rolling" | "append"
}

export function buildSummaryPrompt(input: SummaryPromptInput): string {
  const instructions = renderInstructions(input.config.instructions || DEFAULT_INSTRUCTIONS, input.config)
  const mode = input.mode === "append" ? "independiente" : "consolidado"
  const previous = input.previous.trim() ? input.previous.trim() : "_(vacío)_"
  const description = input.description.trim() ? input.description.trim() : "_(sin descripción)_"

  return `${instructions}

## Contexto
- Nombre: ${input.name}
- Descripción: ${description}
- Modo: ${mode}

## Resumen previo
${previous}

## Conversación nueva
${input.transcript}

## Salida
Devuelve únicamente el Markdown del resumen (máximo ${input.config.maxWords} palabras).`
}

export function renderInstructions(template: string, config: Pick<SummaryConfig, "language" | "maxWords">): string {
  return template
    .replaceAll("{language}", config.language)
    .replaceAll("{maxWords}", String(config.maxWords))
}

export function cleanSummary(text: string, maxWords: number): string {
  const cleaned = clampWords(compactMarkdown(stripOuterFence(text)), maxWords)
  return cleaned.trim()
}

export function sameSummary(a: string, b: string): boolean {
  return normalize(a) === normalize(b)
}

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase()
}
