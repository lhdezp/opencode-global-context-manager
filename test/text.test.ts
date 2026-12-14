import { describe, expect, test } from "bun:test"

import {
  approxTokens,
  byteLength,
  clampWords,
  compactMarkdown,
  normalizeName,
  oneLine,
  plural,
  splitFirstWord,
  stripOuterFence,
  truncateBytes,
} from "../src/text"

describe("normalizeName", () => {
  test("slugifies accents, spaces and punctuation", () => {
    expect(normalizeName("  Proyecto  Ñandú! ")).toBe("proyecto-nandu")
    expect(normalizeName("API_v2.core")).toBe("api_v2.core")
  })

  test("rejects empty and reserved names", () => {
    expect(normalizeName("   ")).toBeUndefined()
    expect(normalizeName("!!!")).toBeUndefined()
    expect(normalizeName("rm")).toBeUndefined()
    expect(normalizeName("index")).toBeUndefined()
  })

  test("trims leading separators and caps length", () => {
    expect(normalizeName("--hola--")).toBe("hola")
    expect(normalizeName("a".repeat(200))?.length).toBe(64)
  })
})

describe("splitFirstWord", () => {
  test("splits on the first run of whitespace", () => {
    expect(splitFirstWord("  alpha  beta gamma ")).toEqual(["alpha", "beta gamma"])
    expect(splitFirstWord("solo")).toEqual(["solo", ""])
    expect(splitFirstWord("")).toEqual(["", ""])
  })
})

describe("byte helpers", () => {
  test("counts UTF-8 bytes", () => {
    expect(byteLength("abc")).toBe(3)
    expect(byteLength("ñ")).toBe(2)
    expect(byteLength("🙂")).toBe(4)
  })

  test("truncates without splitting a code point", () => {
    const out = truncateBytes("🙂🙂🙂", 9)
    expect(byteLength(out)).toBeLessThanOrEqual(9)
    expect(out.startsWith("🙂")).toBe(true)
    expect(out.endsWith("…")).toBe(true)
  })

  test("keeps text under budget untouched", () => {
    expect(truncateBytes("hola", 100)).toBe("hola")
    expect(truncateBytes("hola", 0)).toBe("")
  })
})

describe("markdown helpers", () => {
  test("clamps word count and marks the cut", () => {
    expect(clampWords("uno dos tres", 5)).toBe("uno dos tres")
    expect(clampWords("uno dos tres", 2)).toContain("resumen truncado")
  })

  test("strips a single outer fence", () => {
    expect(stripOuterFence("```md\n# Título\n```")).toBe("# Título")
    expect(stripOuterFence("sin fence")).toBe("sin fence")
    expect(stripOuterFence("```\n```")).toBe("")
  })

  test("compacts blank lines", () => {
    expect(compactMarkdown("a\n\n\n\nb   \n")).toBe("a\n\nb")
  })

  test("flattens one line", () => {
    expect(oneLine("a\n b\tc", 40)).toBe("a b c")
    expect(oneLine("abcdef", 4)).toBe("abc…")
  })

  test("estimates tokens and plurals", () => {
    expect(approxTokens("12345678")).toBe(2)
    expect(plural(1, "nota", "notas")).toBe("1 nota")
    expect(plural(2, "nota", "notas")).toBe("2 notas")
  })
})
