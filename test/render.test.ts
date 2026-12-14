import { describe, expect, test } from "bun:test"

import { contextListLine, fitEntryValue, renderContext, renderIndex } from "../src/render"
import { byteLength } from "../src/text"

const notes = [
  { content: "primera nota", createdAt: Date.UTC(2026, 0, 1) },
  { content: "segunda nota", createdAt: Date.UTC(2026, 0, 2) },
]

describe("renderContext", () => {
  test("renders header, summary and notes", () => {
    const out = renderContext({
      name: "proyecto",
      description: "descripción",
      summary: "## Estado\nTodo listo.",
      notes,
      maxBytes: 4_000,
      maxNoteBytes: 1_000,
    })
    expect(out.content).toContain("# Contexto global: proyecto")
    expect(out.content).toContain("## Resumen")
    expect(out.content).toContain("Todo listo.")
    expect(out.content).toContain("primera nota")
    expect(out.content).toContain("2026-01-02")
    expect(out.omittedNotes).toBe(0)
    expect(out.truncated).toBe(false)
  })

  test("never exceeds the byte budget", () => {
    const out = renderContext({
      name: "grande",
      description: "x".repeat(500),
      summary: "y".repeat(5_000),
      notes: Array.from({ length: 20 }, (_, index) => ({
        content: `nota ${index} ${"z".repeat(300)}`,
        createdAt: Date.UTC(2026, 0, 1) + index,
      })),
      maxBytes: 1_500,
      maxNoteBytes: 800,
    })
    expect(byteLength(out.content)).toBeLessThanOrEqual(1_500)
  })

  test("marks omitted notes", () => {
    const out = renderContext({
      name: "n",
      description: "",
      summary: "resumen",
      notes: Array.from({ length: 10 }, (_, index) => ({
        content: "n".repeat(200),
        createdAt: 1_700_000_000_000 + index,
      })),
      maxBytes: 1_200,
      maxNoteBytes: 400,
    })
    expect(out.omittedNotes).toBeGreaterThan(0)
    expect(out.content).toContain("notas anteriores omitidas")
  })

  test("keeps an oversized single note, truncated", () => {
    const out = renderContext({
      name: "n",
      description: "",
      summary: "resumen",
      notes: [{ content: "n".repeat(5_000), createdAt: 1_700_000_000_000 }],
      maxBytes: 1_000,
      maxNoteBytes: 400,
    })
    expect(out.content).toContain("## Notas")
    expect(out.omittedNotes).toBe(0)
  })

  test("handles an empty summary", () => {
    const out = renderContext({
      name: "n",
      description: "",
      summary: "",
      notes: [],
      maxBytes: 1_000,
      maxNoteBytes: 500,
    })
    expect(out.content).toContain("sin resumen todavía")
  })
})

describe("renderIndex", () => {
  const entries = Array.from({ length: 30 }, (_, index) => ({
    name: `ctx-${index}`,
    description: "descripción de prueba",
  }))

  test("respects the entry and byte budget", () => {
    const out = renderIndex(entries, { maxBytes: 600, maxEntries: 5 })
    expect(byteLength(out)).toBeLessThanOrEqual(600)
    expect(out).toContain("ctx-0")
    expect(out).toContain("más")
  })

  test("is empty without contexts", () => {
    expect(renderIndex([], { maxBytes: 600, maxEntries: 5 })).toBe("")
    expect(renderIndex(entries, { maxBytes: 0, maxEntries: 5 })).toBe("")
  })
})

describe("fitEntryValue", () => {
  test("keeps small values and shrinks big ones", () => {
    expect(fitEntryValue("hola", 100)).toBe("hola")
    const big = "x".repeat(10_000)
    const fitted = fitEntryValue(big, 1_000)
    expect(byteLength(JSON.stringify(fitted))).toBeLessThanOrEqual(1_000)
  })
})

describe("contextListLine", () => {
  test("summarizes a context in one line", () => {
    const line = contextListLine(
      {
        id: 1,
        name: "proyecto",
        description: "",
        summary: "x".repeat(40),
        mode: "rolling",
        deletedAt: null,
        createdAt: 1_700_000_000_000,
        updatedAt: Date.UTC(2026, 5, 1),
        noteCount: 2,
        mergeCount: 3,
        lastItemAt: null,
      },
      true,
    )
    expect(line).toContain("proyecto")
    expect(line).toContain("3 resúmenes")
    expect(line).toContain("2 notas")
    expect(line).toContain("en uso")
    expect(line).toContain("2026-06-01")
  })
})
