import { describe, expect, test } from "bun:test"

import { extractTurns, renderTranscript, sliceAfter, type MessageLike } from "../src/transcript"

const messages: MessageLike[] = [
  { id: "m1", type: "user", text: "hola" },
  {
    id: "m2",
    type: "assistant",
    content: [
      { type: "reasoning", text: "pensando" },
      { type: "text", text: "buenas" },
      { type: "tool", name: "read", state: { input: { filePath: "/tmp/a.ts" } } },
    ],
  },
  { id: "m3", type: "shell" },
  { id: "m4", type: "user", text: "sigue" },
]

describe("sliceAfter", () => {
  test("returns everything without a cursor", () => {
    expect(sliceAfter(messages, undefined).messages).toHaveLength(4)
  })

  test("returns only messages after the cursor", () => {
    const result = sliceAfter(messages, "m2")
    expect(result.cursorFound).toBe(true)
    expect(result.messages.map((message) => message.id)).toEqual(["m3", "m4"])
  })

  test("reports a missing cursor and falls back to the full history", () => {
    const result = sliceAfter(messages, "nope")
    expect(result.cursorFound).toBe(false)
    expect(result.messages).toHaveLength(4)
  })
})

describe("extractTurns", () => {
  test("keeps user and assistant text only by default", () => {
    const turns = extractTurns(messages, false)
    expect(turns.map((turn) => turn.role)).toEqual(["user", "assistant", "user"])
    expect(turns[1]?.text).toBe("buenas")
  })

  test("includes a short tool summary when enabled", () => {
    const turns = extractTurns(messages, true)
    expect(turns[2]).toEqual({ id: "m2", role: "tool", text: "read: filePath=/tmp/a.ts" })
  })

  test("skips empty text", () => {
    expect(extractTurns([{ id: "x", type: "user", text: "   " }], false)).toHaveLength(0)
  })
})

describe("renderTranscript", () => {
  test("labels turns", () => {
    const rendered = renderTranscript(extractTurns(messages, false), 1_000)
    expect(rendered.text).toContain("[usuario]\nhola")
    expect(rendered.text).toContain("[asistente]\nbuenas")
    expect(rendered.truncated).toBe(false)
  })

  test("keeps the tail when the transcript is too long", () => {
    const turns = Array.from({ length: 50 }, (_, index) => ({
      id: `m${index}`,
      role: "user" as const,
      text: `mensaje ${index} ${"x".repeat(40)}`,
    }))
    const rendered = renderTranscript(turns, 400)
    expect(rendered.truncated).toBe(true)
    expect(rendered.text).toContain("conversación truncada")
    expect(rendered.text).toContain("mensaje 49")
    expect(rendered.text).not.toContain("mensaje 0 ")
  })
})
