import { describe, expect, test } from "bun:test"

import { defaultDatabasePath, expandPath, loadConfig } from "../src/config"

describe("loadConfig", () => {
  test("uses defaults without options", () => {
    const { config, warnings } = loadConfig(undefined)
    expect(warnings).toHaveLength(0)
    expect(config.state.mode).toBe("rolling")
    expect(config.state.maxBytes).toBe(6_144)
    expect(config.index.enabled).toBe(true)
    expect(config.tools.enabled).toBe(true)
    expect(config.database).toContain("opencode")
  })

  test("reads nested values", () => {
    const { config } = loadConfig({
      database: "/tmp/x.db",
      summary: { language: "en", maxWords: 200, includeTools: true },
      state: { mode: "append", maxBytes: 4_000 },
      index: { enabled: false, maxEntries: 3 },
      tools: { enabled: false },
      history: { keep: 10 },
      notify: { previewChars: 120 },
    })
    expect(config.database).toBe("/tmp/x.db")
    expect(config.summary.language).toBe("en")
    expect(config.summary.maxWords).toBe(200)
    expect(config.summary.includeTools).toBe(true)
    expect(config.state.mode).toBe("append")
    expect(config.state.maxBytes).toBe(4_000)
    expect(config.index.enabled).toBe(false)
    expect(config.index.maxEntries).toBe(3)
    expect(config.tools.enabled).toBe(false)
    expect(config.history.keep).toBe(10)
    expect(config.notify.previewChars).toBe(120)
  })

  test("warns and clamps invalid values", () => {
    const { config, warnings } = loadConfig({
      summary: { maxWords: "muchas" },
      state: { mode: "otro", maxBytes: 1 },
      index: { enabled: "si" },
    })
    expect(warnings.length).toBeGreaterThanOrEqual(4)
    expect(config.summary.maxWords).toBe(400)
    expect(config.state.mode).toBe("rolling")
    expect(config.state.maxBytes).toBe(1_024)
    expect(config.index.enabled).toBe(true)
  })

  test("validates the summarizer reference", () => {
    expect(loadConfig({ summarizer: { providerID: "p", modelID: "m" } }).config.summarizer).toEqual({
      providerID: "p",
      modelID: "m",
    })
    expect(loadConfig({ summarizer: { providerID: "p" } }).config.summarizer).toBeUndefined()
    expect(loadConfig({ summarizer: "nope" }).warnings.length).toBeGreaterThan(0)
  })

  test("expands a leading tilde", () => {
    expect(expandPath("~")).not.toBe("~")
    expect(expandPath("~/x")).toEndWith("/x")
    expect(expandPath("/abs")).toBe("/abs")
  })

  test("honours the database env override", () => {
    const previous = process.env.OPENCODE_GLOBAL_CONTEXTS_DB
    process.env.OPENCODE_GLOBAL_CONTEXTS_DB = "/tmp/custom.db"
    try {
      expect(defaultDatabasePath()).toBe("/tmp/custom.db")
      expect(loadConfig(undefined).config.database).toBe("/tmp/custom.db")
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_GLOBAL_CONTEXTS_DB
      else process.env.OPENCODE_GLOBAL_CONTEXTS_DB = previous
    }
  })
})
