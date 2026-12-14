import type { Plugin } from "@opencode/plugin"

import { oneLine } from "./text"

export interface NotifyInput {
  /** Human-facing text rendered in the TUI. */
  description: string
  /** Short model-facing note. Kept small on purpose: it is part of later turns. */
  text?: string
  /** Optional preview appended to the description. */
  preview?: string
  previewChars?: number
}

/**
 * Sends a display-only synthetic message. `resume: false` keeps the model idle,
 * so feedback does not start a turn or add a generation cost.
 */
export async function notify(ctx: Plugin.Context, sessionID: string, input: NotifyInput): Promise<void> {
  const preview =
    input.preview && (input.previewChars ?? 300) > 0
      ? `\n${oneLine(input.preview, input.previewChars ?? 300)}`
      : ""
  const description = `${input.description}${preview}`
  try {
    await ctx.session.synthetic({
      sessionID,
      description,
      text: input.text ?? input.description,
      resume: false,
      metadata: { source: "global-contexts" },
    })
  } catch (error) {
    console.warn("[global-contexts] no se pudo mostrar el resultado en la sesión", error)
  }
}

export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === "string") return error
  try {
    return JSON.stringify(error)
  } catch {
    return "error desconocido"
  }
}
