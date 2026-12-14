import { beforeEach, describe, expect, test } from "bun:test"

import { Store } from "../src/db"

let store: Store

beforeEach(() => {
  store = new Store(":memory:")
})

describe("contexts", () => {
  test("creates a context once", () => {
    const first = store.ensure("proyecto", "rolling")
    expect(first.created).toBe(true)
    const second = store.ensure("proyecto", "rolling")
    expect(second.created).toBe(false)
    expect(second.context.id).toBe(first.context.id)
  })

  test("lists contexts with counters", () => {
    const { context } = store.ensure("proyecto", "rolling")
    store.addNote({ contextId: context.id, text: "nota", meta: {} })
    store.recordSummary({ contextId: context.id, generated: "resumen", meta: {}, keepMerges: 5 })
    const [entry] = store.list()
    expect(entry?.noteCount).toBe(1)
    expect(entry?.mergeCount).toBe(1)
  })

  test("soft deletes, restores and purges", () => {
    const { context } = store.ensure("proyecto", "rolling")
    store.addNote({ contextId: context.id, text: "nota", meta: {} })

    expect(store.softDelete("proyecto")?.deletedAt).toBeNumber()
    expect(store.find("proyecto")).toBeUndefined()
    expect(() => store.ensure("proyecto", "rolling")).toThrow(/papelera/)
    expect(store.list()).toHaveLength(0)
    expect(store.list({ includeDeleted: true })).toHaveLength(1)

    expect(store.restore("proyecto")?.deletedAt).toBeNull()
    expect(store.find("proyecto")).toBeDefined()

    expect(store.purge("proyecto")).toBeDefined()
    expect(store.find("proyecto", { includeDeleted: true })).toBeUndefined()
    expect(store.list({ includeDeleted: true })).toHaveLength(0)
  })

  test("purge removes items through the foreign key cascade", () => {
    const { context } = store.ensure("proyecto", "rolling")
    store.addNote({ contextId: context.id, text: "nota", meta: {} })
    store.purge("proyecto")
    expect(store.notes(context.id)).toHaveLength(0)
  })

  test("updates mode and description", () => {
    const { context } = store.ensure("proyecto", "rolling")
    store.setMode(context.id, "append")
    store.setDescription(context.id, "una descripción")
    const updated = store.getById(context.id)
    expect(updated?.mode).toBe("append")
    expect(updated?.description).toBe("una descripción")
  })
})

describe("summary state", () => {
  test("rolling mode replaces the summary", () => {
    const { context } = store.ensure("proyecto", "rolling")
    store.recordSummary({ contextId: context.id, generated: "uno", meta: {}, keepMerges: 5 })
    const result = store.recordSummary({ contextId: context.id, generated: "dos", meta: {}, keepMerges: 5 })
    expect(result.summary).toBe("dos")
  })

  test("append mode concatenates summaries", () => {
    const { context } = store.ensure("proyecto", "append")
    store.recordSummary({ contextId: context.id, generated: "uno", meta: {}, keepMerges: 5 })
    const result = store.recordSummary({ contextId: context.id, generated: "dos", meta: {}, keepMerges: 5 })
    expect(result.summary).toContain("uno")
    expect(result.summary).toContain("dos")
    expect(result.summary).toContain("---")
  })

  test("prunes old merge items but keeps the audit trail of notes", () => {
    const { context } = store.ensure("proyecto", "rolling")
    for (let index = 0; index < 5; index += 1) {
      store.recordSummary({ contextId: context.id, generated: `v${index}`, meta: {}, keepMerges: 2 })
    }
    store.addNote({ contextId: context.id, text: "nota", meta: {} })
    expect(store.merges(context.id, 10)).toHaveLength(2)
    expect(store.notes(context.id)).toHaveLength(1)
  })

  test("stores and reads the session cursor", () => {
    const { context } = store.ensure("proyecto", "rolling")
    expect(store.getCursor("ses", context.id)).toBeUndefined()
    store.recordSummary({
      contextId: context.id,
      generated: "uno",
      meta: {},
      keepMerges: 5,
      cursor: { sessionId: "ses", lastMessageId: "m9" },
    })
    expect(store.getCursor("ses", context.id)).toBe("m9")
    store.setCursor("ses", context.id, "m12")
    expect(store.getCursor("ses", context.id)).toBe("m12")
  })

  test("cursors are scoped per context", () => {
    const a = store.ensure("a", "rolling").context
    const b = store.ensure("b", "rolling").context
    store.setCursor("ses", a.id, "m1")
    expect(store.getCursor("ses", b.id)).toBeUndefined()
  })
})

describe("search", () => {
  test("finds items by content", () => {
    const { context } = store.ensure("proyecto", "rolling")
    store.addNote({ contextId: context.id, text: "usa pnpm para instalar", meta: {} })
    store.addNote({ contextId: context.id, text: "otra cosa distinta", meta: {} })
    const matches = store.search(context.id, "pnpm")
    expect(matches).toHaveLength(1)
    expect(matches[0]?.content).toContain("pnpm")
  })

  test("returns nothing for an empty query", () => {
    const { context } = store.ensure("proyecto", "rolling")
    expect(store.search(context.id, "   ")).toHaveLength(0)
  })

  test("does not leak items across contexts", () => {
    const a = store.ensure("a", "rolling").context
    const b = store.ensure("b", "rolling").context
    store.addNote({ contextId: a.id, text: "secreto compartido", meta: {} })
    expect(store.search(b.id, "secreto")).toHaveLength(0)
  })
})

describe("versioning", () => {
  test("bumps the version on writes", () => {
    const before = store.dataVersion()
    store.ensure("proyecto", "rolling")
    expect(store.dataVersion()).toBe(before + 1)
  })

  test("does not bump when reading", () => {
    store.ensure("proyecto", "rolling")
    const version = store.dataVersion()
    store.list()
    store.find("proyecto")
    expect(store.dataVersion()).toBe(version)
  })
})
