import { describe, expect, test } from "bun:test"

import { buildSummaryPrompt, cleanSummary, renderInstructions, sameSummary } from "../src/summary"
import { defaults } from "../src/config"

describe("buildSummaryPrompt", () => {
  const config = { ...defaults.summary, language: "es", maxWords: 120 }

  test("includes name, mode, previous summary and transcript", () => {
    const prompt = buildSummaryPrompt({
      name: "proyecto",
      description: "estado del proyecto",
      previous: "resumen anterior",
      transcript: "[usuario]\nhola",
      config,
      mode: "rolling",
    })
    expect(prompt).toContain("- Nombre: proyecto")
    expect(prompt).toContain("- Modo: consolidado")
    expect(prompt).toContain("resumen anterior")
    expect(prompt).toContain("[usuario]\nhola")
    expect(prompt).toContain("120 palabras")
  })

  test("marks append mode as independent", () => {
    const prompt = buildSummaryPrompt({
      name: "n",
      description: "",
      previous: "",
      transcript: "x",
      config,
      mode: "append",
    })
    expect(prompt).toContain("- Modo: independiente")
    expect(prompt).toContain("_(vacío)_")
    expect(prompt).toContain("_(sin descripción)_")
  })

  test("custom instructions replace the defaults", () => {
    const prompt = buildSummaryPrompt({
      name: "n",
      description: "",
      previous: "",
      transcript: "x",
      config: { ...config, instructions: "Resume en {language} con {maxWords} palabras." },
      mode: "rolling",
    })
    expect(prompt).toContain("Resume en es con 120 palabras.")
    expect(prompt).not.toContain("Eres un asistente experto")
  })
})

describe("renderInstructions", () => {
  test("replaces every placeholder", () => {
    expect(renderInstructions("{language}/{language} {maxWords}", { language: "en", maxWords: 10 })).toBe("en/en 10")
  })
})

describe("cleanSummary", () => {
  test("strips fences and trailing blank lines", () => {
    expect(cleanSummary("```md\n## Estado\nok\n```\n", 400)).toBe("## Estado\nok")
  })

  test("clamps the word count", () => {
    const text = Array.from({ length: 50 }, (_, index) => `w${index}`).join(" ")
    expect(cleanSummary(text, 10)).toContain("resumen truncado")
  })

  test("collapses extra blank lines", () => {
    expect(cleanSummary("a\n\n\n\nb", 400)).toBe("a\n\nb")
  })
})

describe("sameSummary", () => {
  test("ignores whitespace and case", () => {
    expect(sameSummary("Hola   mundo", "hola mundo")).toBe(true)
    expect(sameSummary("hola", "adios")).toBe(false)
  })
})
