/**
 * Extracts a compact conversation transcript from the session messages returned
 * by `ctx.session.context`. Only model/user text is included by default, which
 * is what keeps summarization cheap.
 */

export interface MessageLike {
  id: string
  type: string
  text?: string
  content?: readonly unknown[]
}

export interface Turn {
  id: string
  role: "user" | "assistant" | "tool"
  text: string
}

export function sliceAfter(
  messages: readonly MessageLike[],
  cursor: string | undefined,
): { messages: MessageLike[]; cursorFound: boolean } {
  if (!cursor) return { messages: [...messages], cursorFound: true }
  const index = messages.findIndex((message) => message.id === cursor)
  if (index === -1) return { messages: [...messages], cursorFound: false }
  return { messages: messages.slice(index + 1), cursorFound: true }
}

export function extractTurns(messages: readonly MessageLike[], includeTools: boolean): Turn[] {
  const turns: Turn[] = []
  for (const message of messages) {
    if (message.type === "user") {
      const text = typeof message.text === "string" ? message.text.trim() : ""
      if (text) turns.push({ id: message.id, role: "user", text })
      continue
    }
    if (message.type !== "assistant") continue
    for (const part of message.content ?? []) {
      if (!isRecord(part)) continue
      if (part.type === "text" && typeof part.text === "string") {
        const text = part.text.trim()
        if (text) turns.push({ id: message.id, role: "assistant", text })
        continue
      }
      if (!includeTools || part.type !== "tool") continue
      const name = typeof part.name === "string" ? part.name : "tool"
      const summary = describeToolInput(part.state)
      if (summary) turns.push({ id: message.id, role: "tool", text: `${name}: ${summary}` })
    }
  }
  return turns
}

function describeToolInput(state: unknown): string | undefined {
  if (!isRecord(state)) return undefined
  const input = state.input
  if (!isRecord(input)) return undefined
  for (const key of ["filePath", "path", "command", "pattern", "query", "url", "description"]) {
    const value = input[key]
    if (typeof value === "string" && value.trim()) {
      return `${key}=${truncate(value.trim(), 160)}`
    }
  }
  try {
    const json = JSON.stringify(input)
    if (json && json !== "{}") return truncate(json, 160)
  } catch {
    // Ignore non-serializable input.
  }
  return undefined
}

export interface RenderedTranscript {
  text: string
  turns: number
  truncated: boolean
}

export function renderTranscript(turns: readonly Turn[], maxChars: number): RenderedTranscript {
  const blocks: string[] = []
  for (const turn of turns) {
    const label = turn.role === "user" ? "usuario" : turn.role === "assistant" ? "asistente" : "herramienta"
    blocks.push(`[${label}]\n${turn.text}`)
  }
  const text = blocks.join("\n\n")
  if (maxChars <= 0) return { text: "", turns: turns.length, truncated: text.length > 0 }
  const chars = Array.from(text)
  if (chars.length <= maxChars) return { text, turns: turns.length, truncated: false }
  const tail = chars.slice(chars.length - maxChars).join("")
  const boundary = tail.indexOf("\n\n")
  const trimmed = boundary >= 0 && boundary < 2_000 ? tail.slice(boundary + 2) : tail
  return {
    text: `[…conversación truncada; se conserva el final]\n\n${trimmed}`,
    turns: turns.length,
    truncated: true,
  }
}

export function messageText(message: MessageLike): string {
  if (message.type === "user") return typeof message.text === "string" ? message.text : ""
  if (message.type !== "assistant") return ""
  return (message.content ?? [])
    .filter(isRecord)
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text as string)
    .join("\n")
}

function isRecord(value: unknown): value is Record<string, any> {
  return !!value && typeof value === "object"
}

function truncate(value: string, max: number): string {
  const chars = Array.from(value)
  return chars.length <= max ? value : `${chars.slice(0, max - 1).join("")}…`
}
