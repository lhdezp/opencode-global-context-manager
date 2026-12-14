import { describe, expect, test } from "bun:test"
import type { Plugin } from "@opencode/plugin"

import plugin from "../src/index"

interface MockOptions {
  options?: Record<string, unknown>
  messages?: readonly MessageLike[]
  generated?: string
}

interface MessageLike {
  id: string
  type: string
  text?: string
  content?: readonly { type: string; text?: string }[]
}

interface Mock {
  ctx: Plugin.Context
  entries: Map<string, unknown>
  synthetic: string[]
  commands: Map<string, { execute: (input: { sessionID: string; prompt: { text: string } }) => Promise<void> }>
  tools: Map<string, { execute: (input: unknown, context: unknown) => Promise<{ content?: unknown }> }>
  generateCalls: string[]
}

function makeMock(input: MockOptions = {}): Mock {
  const entries = new Map<string, unknown>()
  const synthetic: string[] = []
  const commands = new Map<string, any>()
  const tools = new Map<string, any>()
  const generateCalls: string[] = []

  const ctx = {
    options: input.options ?? { database: ":memory:" },
    location: { directory: "/tmp/proyecto", project: { id: "proj_test" } },
    command: {
      transform: async (callback: (editor: unknown) => void) => {
        callback({ add: (definition: { name: string }) => commands.set(definition.name, definition) })
        return { dispose: async () => {} }
      },
    },
    tool: {
      transform: async (callback: (editor: unknown) => void) => {
        callback({ add: (definition: { name: string }) => tools.set(definition.name, definition) })
        return { dispose: async () => {} }
      },
    },
    session: {
      hook: async () => ({ dispose: async () => {} }),
      get: async () => ({ model: { providerID: "provider", id: "model" } }),
      context: async () => input.messages ?? [],
      synthetic: async (payload: { description?: string; text: string }) => {
        synthetic.push(payload.description ?? payload.text)
        return undefined
      },
      instructions: {
        entry: {
          list: async () => [...entries.entries()].map(([key, value]) => ({ key, value })),
          put: async (payload: { key: string; value: unknown }) => {
            entries.set(payload.key, payload.value)
          },
          remove: async (payload: { key: string }) => {
            entries.delete(payload.key)
          },
        },
      },
    },
    model: {
      default: async () => ({ data: { providerID: "provider", id: "model" } }),
    },
    experimental: {
      generate: {
        text: async (payload: { prompt: string }) => {
          generateCalls.push(payload.prompt)
          return { text: input.generated ?? "## Estado\nTodo listo." }
        },
      },
    },
  } as unknown as Plugin.Context

  return { ctx, entries, synthetic, commands, tools, generateCalls }
}

async function setup(mock: Mock): Promise<void> {
  const cleanup = await plugin.setup(mock.ctx)
  expect(typeof cleanup).toBe("function")
}

const conversation: MessageLike[] = [
  { id: "m1", type: "user", text: "quiero montar el proyecto" },
  { id: "m2", type: "assistant", content: [{ type: "text", text: "usamos pnpm y bun" }] },
]

function command(mock: Mock, name: string, text: string) {
  const definition = mock.commands.get(name)
  if (!definition) throw new Error(`comando no registrado: ${name}`)
  return definition.execute({ sessionID: "ses_test", prompt: { text } })
}

describe("plugin setup", () => {
  test("registers commands and the read tool", async () => {
    const mock = makeMock()
    await setup(mock)
    expect([...mock.commands.keys()].sort()).toEqual([
      "add-context",
      "contexts",
      "unuse-context",
      "use-context",
    ])
    expect(mock.tools.has("global_contexts_read")).toBe(true)
  })

  test("can run without tools", async () => {
    const mock = makeMock({ options: { database: ":memory:", tools: { enabled: false } } })
    await setup(mock)
    expect(mock.tools.size).toBe(0)
  })
})

describe("/add-context with literal text", () => {
  test("stores a note and refreshes the index", async () => {
    const mock = makeMock()
    await setup(mock)
    await command(mock, "add-context", "proyecto recordar usar pnpm")

    expect(mock.entries.has("global.contexts.index")).toBe(true)
    expect(String(mock.entries.get("global.contexts.index"))).toContain("proyecto")
    expect(mock.synthetic.join("\n")).toContain("Nota añadida")
    expect(mock.generateCalls).toHaveLength(0)
  })

  test("rejects an invalid name", async () => {
    const mock = makeMock()
    await setup(mock)
    await command(mock, "add-context", "!!! algo")
    expect(mock.synthetic.join("\n")).toContain("Nombre de contexto inválido")
    expect(mock.entries.size).toBe(0)
  })

  test("rejects an oversized note", async () => {
    const mock = makeMock({ options: { database: ":memory:", state: { maxNoteCharsPerItem: 100 } } })
    await setup(mock)
    await command(mock, "add-context", `proyecto ${"x".repeat(500)}`)
    expect(mock.synthetic.join("\n")).toContain("límite por nota")
  })
})

describe("/add-context with a summary", () => {
  test("summarizes new conversation with the session model", async () => {
    const mock = makeMock({ messages: conversation })
    await setup(mock)
    await command(mock, "add-context", "proyecto")

    expect(mock.generateCalls).toHaveLength(1)
    expect(mock.generateCalls[0]).toContain("quiero montar el proyecto")
    expect(mock.generateCalls[0]).toContain("usamos pnpm y bun")
    expect(mock.synthetic.join("\n")).toContain("Resumen añadido")
  })

  test("skips when there is nothing new", async () => {
    const mock = makeMock({ messages: conversation })
    await setup(mock)
    await command(mock, "add-context", "proyecto")
    await command(mock, "add-context", "proyecto")

    expect(mock.generateCalls).toHaveLength(1)
    expect(mock.synthetic.join("\n")).toContain("No hay mensajes nuevos")
  })

  test("reports a generation failure without saving", async () => {
    const mock = makeMock({ messages: conversation })
    ;(mock.ctx as any).experimental.generate.text = async () => {
      throw new Error("modelo caído")
    }
    const original = console.error
    console.error = () => {}
    try {
      await setup(mock)
      await command(mock, "add-context", "proyecto")
    } finally {
      console.error = original
    }
    expect(mock.synthetic.join("\n")).toContain("No se pudo generar el resumen")
  })
})

describe("/use-context", () => {
  test("injects the rendered context", async () => {
    const mock = makeMock({ messages: conversation })
    await setup(mock)
    await command(mock, "add-context", "proyecto")
    await command(mock, "use-context", "proyecto")

    const value = String(mock.entries.get("global.contexts.proyecto"))
    expect(value).toContain("# Contexto global: proyecto")
    expect(value).toContain("Todo listo.")
    expect(mock.synthetic.join("\n")).toContain("Adjuntados: proyecto")
  })

  test("reports unknown names", async () => {
    const mock = makeMock()
    await setup(mock)
    await command(mock, "use-context", "fantasma")
    expect(mock.synthetic.join("\n")).toContain("No encontrados: fantasma")
  })

  test("removes attached contexts", async () => {
    const mock = makeMock()
    await setup(mock)
    await command(mock, "add-context", "proyecto hola")
    await command(mock, "use-context", "proyecto")
    expect(mock.entries.has("global.contexts.proyecto")).toBe(true)

    await command(mock, "unuse-context", "proyecto")
    expect(mock.entries.has("global.contexts.proyecto")).toBe(false)
  })
})

describe("/contexts", () => {
  test("lists, shows and trashes contexts", async () => {
    const mock = makeMock()
    await setup(mock)
    await command(mock, "add-context", "proyecto hola mundo")

    await command(mock, "contexts", "")
    expect(mock.synthetic.join("\n")).toContain("Contextos globales (1)")

    await command(mock, "contexts", "proyecto")
    expect(mock.synthetic.join("\n")).toContain("hola mundo")

    await command(mock, "contexts", "rm proyecto")
    expect(mock.synthetic.join("\n")).toContain("papelera")

    await command(mock, "contexts", "--trash")
    expect(mock.synthetic.join("\n")).toContain("Papelera")

    await command(mock, "contexts", "restore proyecto")
    expect(mock.synthetic.join("\n")).toContain("restaurado")
  })

  test("requires confirmation to purge", async () => {
    const mock = makeMock()
    await setup(mock)
    await command(mock, "add-context", "proyecto hola")
    await command(mock, "contexts", "purge proyecto")
    expect(mock.synthetic.join("\n")).toContain("--yes")

    await command(mock, "contexts", "purge proyecto --yes")
    expect(mock.synthetic.join("\n")).toContain("eliminado definitivamente")
    await command(mock, "contexts", "")
    expect(mock.synthetic.join("\n")).toContain("No hay contextos globales")
  })

  test("stores a description used by the index", async () => {
    const mock = makeMock()
    await setup(mock)
    await command(mock, "add-context", "proyecto hola")
    await command(mock, "contexts", "describe proyecto estado del proyecto")
    expect(String(mock.entries.get("global.contexts.index"))).toContain("estado del proyecto")
  })
})

describe("global_contexts_read", () => {
  test("lists contexts without a name", async () => {
    const mock = makeMock()
    await setup(mock)
    await command(mock, "add-context", "proyecto hola")

    const result = await mock.tools.get("global_contexts_read")!.execute({}, {})
    expect(String(result.content)).toContain("proyecto")
  })

  test("reads a context that is not attached", async () => {
    const mock = makeMock()
    await setup(mock)
    await command(mock, "add-context", "proyecto hola mundo")

    const result = await mock.tools.get("global_contexts_read")!.execute({ name: "proyecto" }, {})
    expect(String(result.content)).toContain("# Contexto global: proyecto")
    expect(String(result.content)).toContain("hola mundo")
  })

  test("searches inside a context", async () => {
    const mock = makeMock()
    await setup(mock)
    await command(mock, "add-context", "proyecto usar pnpm")
    await command(mock, "add-context", "proyecto otra nota")

    const result = await mock.tools.get("global_contexts_read")!.execute({ name: "proyecto", query: "pnpm" }, {})
    expect(String(result.content)).toContain("coincidencias")
    expect(String(result.content)).toContain("pnpm")
  })

  test("explains a missing context", async () => {
    const mock = makeMock()
    await setup(mock)
    const result = await mock.tools.get("global_contexts_read")!.execute({ name: "fantasma" }, {})
    expect(String(result.content)).toContain("No existe el contexto global")
  })
})
