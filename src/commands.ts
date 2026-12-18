import type { Plugin } from "@opencode/plugin"

import { limits, type Config } from "./config"
import type { Store } from "./db"
import { errorText, notify } from "./feedback"
import type { KeyedMutex } from "./mutex"
import { contextListLine, fitEntryValue, renderContext, renderIndex } from "./render"
import { buildSummaryPrompt, cleanSummary, sameSummary } from "./summary"
import { contextKey, CONTEXT_PREFIX, SessionSync } from "./sync"
import {
  approxTokens,
  formatDate,
  normalizeName,
  oneLine,
  plural,
  splitFirstWord,
  truncateBytes,
} from "./text"
import { extractTurns, renderTranscript, sliceAfter, type MessageLike } from "./transcript"

export interface CommandDeps {
  config: Config
  store: Store
  sync: SessionSync
  mutex: KeyedMutex
}

interface Invocation {
  sessionID: string
  prompt: { text: string }
}

export async function registerCommands(ctx: Plugin.Context, deps: CommandDeps): Promise<void> {
  await ctx.command.transform((editor) => {
    editor.add({
      name: "add-context",
      description: "Summarize this session into a global context, or add literal text",
      execute: (input) => guard(ctx, input.sessionID, () => addContext(ctx, deps, input)),
    })
    editor.add({
      name: "contexts",
      description: "List, inspect or delete global contexts",
      execute: (input) => guard(ctx, input.sessionID, () => contexts(ctx, deps, input)),
    })
    editor.add({
      name: "use-context",
      description: "Inject global contexts into this session",
      execute: (input) => guard(ctx, input.sessionID, () => useContext(ctx, deps, input)),
    })
    editor.add({
      name: "unuse-context",
      description: "Remove global contexts from this session",
      execute: (input) => guard(ctx, input.sessionID, () => unuseContext(ctx, input)),
    })
  })
  console.log("[global-contexts] comandos registrados: /add-context, /contexts, /use-context, /unuse-context")
}

async function guard(ctx: Plugin.Context, sessionID: string, task: () => Promise<void>): Promise<void> {
  try {
    await task()
  } catch (error) {
    console.error("[global-contexts] comando falló", error)
    await notify(ctx, sessionID, {
      description: `Error: ${oneLine(errorText(error), 300)}`,
      text: "El comando de contextos globales falló.",
    })
  }
}

// ---------------------------------------------------------------------------
// /add-context
// ---------------------------------------------------------------------------

async function addContext(ctx: Plugin.Context, deps: CommandDeps, input: Invocation): Promise<void> {
  const raw = input.prompt.text.trim()
  if (!raw) {
    await usage(ctx, deps, input.sessionID)
    return
  }

  const [rawName] = splitFirstWord(raw)
  const name = normalizeName(rawName)
  if (!name) {
    await notify(ctx, input.sessionID, {
      description: `Nombre de contexto inválido: «${oneLine(rawName, 60)}». Usa letras, números, punto, guion o guion bajo.`,
      text: "Nombre de contexto inválido.",
    })
    return
  }

  const literal = raw.slice(rawName.length).trim()
  if (literal) {
    await addLiteral(ctx, deps, input.sessionID, name, literal)
    return
  }

  await addSummary(ctx, deps, input.sessionID, name)
}

async function addLiteral(
  ctx: Plugin.Context,
  deps: CommandDeps,
  sessionID: string,
  name: string,
  text: string,
): Promise<void> {
  const bytes = new TextEncoder().encode(text).length
  if (bytes > deps.config.state.maxNoteCharsPerItem) {
    await notify(ctx, sessionID, {
      description: `La nota tiene ${bytes} bytes; el límite por nota es ${deps.config.state.maxNoteCharsPerItem} bytes. Divídela en varias invocaciones o sube state.maxNoteCharsPerItem.`,
      text: "Nota demasiado larga para el contexto global.",
    })
    return
  }

  await deps.mutex.run(name, async () => {
    const { context } = deps.store.ensure(name, deps.config.state.mode)
    const itemId = deps.store.addNote({
      contextId: context.id,
      text,
      meta: sessionMeta(ctx, sessionID),
    })
    await deps.sync.sync(ctx, sessionID, { force: true })

    const state = deps.store.getById(context.id)
    const stateTokens = state ? approxTokens(state.summary) : 0
    await notify(ctx, sessionID, {
      description: `Nota añadida a «${name}» (#${itemId}, ${plural(bytes, "byte", "bytes")}${stateTokens > 0 ? `, ${stateTokens} tok de resumen` : ""}).`,
      text: `El usuario añadió una nota al contexto global «${name}» (#${itemId}).`,
      preview: text,
      previewChars: deps.config.notify.previewChars,
    })
  })
}

async function addSummary(ctx: Plugin.Context, deps: CommandDeps, sessionID: string, name: string): Promise<void> {
  await deps.mutex.run(name, async () => {
    const { context } = deps.store.ensure(name, deps.config.state.mode)
    const cursor = deps.store.getCursor(sessionID, context.id)
    const all = (await ctx.session.context({ sessionID })) as readonly MessageLike[]
    const slice = sliceAfter(all, cursor)
    const turns = extractTurns(slice.messages, deps.config.summary.includeTools)

    if (turns.length === 0) {
      await notify(ctx, sessionID, {
        description: `No hay mensajes nuevos que resumir para «${name}» desde la última vez.`,
        text: `No había conversación nueva para el contexto global «${name}».`,
      })
      return
    }

    const transcript = renderTranscript(turns, deps.config.summary.maxTranscriptChars)
    const previous = deps.store.getById(context.id)?.summary ?? ""
    const model = await resolveModel(ctx, sessionID, deps.config)
    const prompt = buildSummaryPrompt({
      name,
      description: context.description,
      previous,
      transcript: transcript.text,
      config: deps.config.summary,
      mode: context.mode,
    })

    let generated: string
    try {
      const result = await ctx.experimental.generate.text({ prompt, ...(model ? { model } : {}) })
      generated = cleanSummary(result.text, deps.config.summary.maxWords)
    } catch (error) {
      console.error("[global-contexts] resumen falló", error)
      await notify(ctx, sessionID, {
        description: `No se pudo generar el resumen de «${name}»: ${oneLine(errorText(error), 220)}`,
        text: `Falló el resumen para el contexto global «${name}».`,
      })
      return
    }

    if (!generated) {
      await notify(ctx, sessionID, {
        description: `El modelo devolvió un resumen vacío para «${name}»; no se guardó nada.`,
        text: `Resumen vacío para el contexto global «${name}».`,
      })
      return
    }

    const lastMessageId = all[all.length - 1]?.id
    const firstMessageId = slice.messages[0]?.id

    if (context.mode === "rolling" && previous.trim() && sameSummary(generated, previous)) {
      await notify(ctx, sessionID, {
        description: `«${name}» sin cambios: el resumen generado es idéntico al actual.`,
        text: `El contexto global «${name}» no cambió.`,
      })
      return
    }

    const meta = sessionMeta(ctx, sessionID)
    const saved = deps.store.recordSummary({
      contextId: context.id,
      generated,
      meta: {
        ...meta,
        ...(firstMessageId ? { firstMessageId } : {}),
        ...(lastMessageId ? { lastMessageId } : {}),
        messageCount: slice.messages.length,
        ...(model ? { model: `${model.providerID}/${model.id}` } : {}),
      },
      keepMerges: deps.config.history.keep,
      ...(lastMessageId ? { cursor: { sessionId: sessionID, lastMessageId } } : {}),
    })

    await deps.sync.sync(ctx, sessionID, { force: true })
    const tokens = approxTokens(saved.summary)
    const notes = deps.store.notes(context.id).length
    const cursorNote = slice.cursorFound
      ? ""
      : " (no se encontró el cursor anterior; se resumió todo el historial)"
    const truncatedNote = transcript.truncated ? " · transcript truncado" : ""

    await notify(ctx, sessionID, {
      description: `Resumen añadido a «${name}» (#${saved.itemId}, ${turns.length} mensajes, ~${tokens} tok en total, ${plural(notes, "nota", "notas")})${truncatedNote}${cursorNote}.`,
      text: `El usuario actualizó el contexto global «${name}» (item #${saved.itemId}).`,
      preview: generated,
      previewChars: deps.config.notify.previewChars,
    })
  })
}

/** Plain shape accepted by `experimental.generate.text`. */
interface GenerateModel {
  providerID: string
  id: string
  variant?: string
}

async function resolveModel(
  ctx: Plugin.Context,
  sessionID: string,
  config: Config,
): Promise<GenerateModel | undefined> {
  if (config.summarizer) {
    return {
      providerID: config.summarizer.providerID,
      id: config.summarizer.modelID,
      ...(config.summarizer.variant ? { variant: config.summarizer.variant } : {}),
    }
  }
  try {
    const session = await ctx.session.get({ sessionID })
    if (session.model) {
      return {
        providerID: session.model.providerID,
        id: session.model.id,
        ...(session.model.variant ? { variant: session.model.variant } : {}),
      }
    }
  } catch (error) {
    console.warn("[global-contexts] no se pudo leer el modelo de la sesión", errorText(error))
  }
  try {
    const fallback = await ctx.model.default()
    if (fallback.data) return { providerID: fallback.data.providerID, id: fallback.data.id }
  } catch (error) {
    console.warn("[global-contexts] no se pudo resolver el modelo por defecto", errorText(error))
  }
  return undefined
}

function sessionMeta(ctx: Plugin.Context, sessionID: string): {
  sessionId: string
  directory?: string
  project?: string
} {
  return {
    sessionId: sessionID,
    directory: ctx.location.directory,
    ...(ctx.location.project?.id ? { project: ctx.location.project.id } : {}),
  }
}

// ---------------------------------------------------------------------------
// /contexts
// ---------------------------------------------------------------------------

async function contexts(ctx: Plugin.Context, deps: CommandDeps, input: Invocation): Promise<void> {
  const raw = input.prompt.text.trim()
  if (!raw || raw === "list" || raw === "help") {
    await listContexts(ctx, deps, input.sessionID, false)
    return
  }
  if (raw === "--trash" || raw === "trash") {
    await listContexts(ctx, deps, input.sessionID, true)
    return
  }

  const [command, rest] = splitFirstWord(raw)
  if (command === "rm" || command === "delete") {
    await removeContext(ctx, deps, input.sessionID, rest)
    return
  }
  if (command === "restore") {
    await restoreContext(ctx, deps, input.sessionID, rest)
    return
  }
  if (command === "purge") {
    await purgeContext(ctx, deps, input.sessionID, rest)
    return
  }
  if (command === "desc" || command === "describe") {
    await describeContext(ctx, deps, input.sessionID, rest)
    return
  }

  const [rawName, flags] = splitFirstWord(raw)
  const name = normalizeName(rawName)
  if (!name) {
    await notify(ctx, input.sessionID, {
      description: `Nombre inválido: «${oneLine(rawName, 60)}». Usa /contexts para ver los disponibles.`,
      text: "Nombre de contexto inválido.",
    })
    return
  }
  await showContext(ctx, deps, input.sessionID, name, flags.includes("--history"))
}

async function listContexts(
  ctx: Plugin.Context,
  deps: CommandDeps,
  sessionID: string,
  trash: boolean,
): Promise<void> {
  const entries = await safeEntries(ctx, sessionID)
  const inUse = new Set(
    entries
      .filter((entry) => entry.key.startsWith(CONTEXT_PREFIX))
      .map((entry) => entry.key.slice(CONTEXT_PREFIX.length)),
  )

  const contexts = deps.store.list({ includeDeleted: true })
  const filtered = trash
    ? contexts.filter((context) => context.deletedAt !== null)
    : contexts.filter((context) => context.deletedAt === null)

  if (filtered.length === 0) {
    await notify(ctx, sessionID, {
      description: trash
        ? "La papelera está vacía."
        : "No hay contextos globales todavía. Crea uno con /add-context <nombre> [texto].",
      text: trash ? "Papelera de contextos vacía." : "No hay contextos globales.",
    })
    return
  }

  const lines = filtered.map((context) => {
    if (context.deletedAt !== null) {
      return `- ${context.name} · papelera desde ${formatDate(context.deletedAt)} · ${plural(
        context.mergeCount,
        "resumen",
        "resúmenes",
      )} · ${plural(context.noteCount, "nota", "notas")}`
    }
    return contextListLine(context, inUse.has(context.name))
  })
  const header = trash ? `Papelera (${filtered.length}):` : `Contextos globales (${filtered.length}):`
  const body = truncateBytes(`${header}\n${lines.join("\n")}`, 3_500)
  await notify(ctx, sessionID, {
    description: body,
    text: trash ? "Listado de la papelera de contextos globales." : "Listado de contextos globales.",
  })
}

async function showContext(
  ctx: Plugin.Context,
  deps: CommandDeps,
  sessionID: string,
  name: string,
  history: boolean,
): Promise<void> {
  const context = deps.store.find(name)
  if (!context) {
    const deleted = deps.store.find(name, { includeDeleted: true })
    await notify(ctx, sessionID, {
      description: deleted
        ? `«${name}» está en la papelera. Recupéralo con /contexts restore ${name}.`
        : `No existe el contexto «${name}». Usa /contexts para ver los disponibles.`,
      text: `No se encontró el contexto global «${name}».`,
    })
    return
  }

  const entries = await safeEntries(ctx, sessionID)
  const inUse = entries.some((entry) => entry.key === contextKey(name))
  const notes = deps.store.notes(context.id)
  const rendered = renderContext({
    name: context.name,
    description: context.description,
    summary: context.summary,
    notes,
    maxBytes: Math.max(2_000, Math.min(8_000, deps.config.state.maxBytes * 2)),
    maxNoteBytes: deps.config.state.maxNoteBytes,
  })

  const stats = [
    `modo: ${context.mode}`,
    `actualizado: ${formatDate(context.updatedAt)}`,
    `~${rendered.tokens} tok`,
    `${plural(notes.length, "nota", "notas")}`,
    inUse ? "en uso en esta sesión" : "no inyectado",
  ].join(" · ")

  let body = `${rendered.content}\n\n_${stats}_`
  if (history) {
    const items = deps.store.allItems(context.id, 20)
    const lines = items.map((item) => {
      const date = formatDate(item.createdAt)
      const content = truncateBytes(item.content.replace(/\s+/g, " ").trim(), 400)
      return `- #${item.id} · ${item.kind} · ${date} · ${content}`
    })
    body += `\n\n## Historial (últimos ${items.length})\n${lines.join("\n") || "_(vacío)_"}`
  }

  await notify(ctx, sessionID, {
    description: truncateBytes(body, 8_000),
    text: `Vista del contexto global «${name}».`,
  })
}

async function removeContext(
  ctx: Plugin.Context,
  deps: CommandDeps,
  sessionID: string,
  rawName: string,
): Promise<void> {
  const name = normalizeName(rawName)
  if (!name) return invalidName(ctx, sessionID, rawName)
  const removed = deps.store.softDelete(name)
  if (!removed) {
    await notify(ctx, sessionID, {
      description: `No existe el contexto «${name}».`,
      text: `No existe el contexto «${name}».`,
    })
    return
  }
  await removeEntry(ctx, sessionID, name)
  await notify(ctx, sessionID, {
    description: `Contexto «${name}» movido a la papelera. Recupéralo con /contexts restore ${name} o bórralo del todo con /contexts purge ${name} --yes.`,
    text: `El contexto global «${name}» se movió a la papelera.`,
  })
}

async function restoreContext(
  ctx: Plugin.Context,
  deps: CommandDeps,
  sessionID: string,
  rawName: string,
): Promise<void> {
  const name = normalizeName(rawName)
  if (!name) return invalidName(ctx, sessionID, rawName)
  const restored = deps.store.restore(name)
  if (!restored) {
    await notify(ctx, sessionID, {
      description: `«${name}» no está en la papelera (o no existe).`,
      text: `No se pudo restaurar «${name}».`,
    })
    return
  }
  await notify(ctx, sessionID, {
    description: `Contexto «${name}» restaurado.`,
    text: `El contexto global «${name}» se restauró.`,
  })
}

async function purgeContext(
  ctx: Plugin.Context,
  deps: CommandDeps,
  sessionID: string,
  rest: string,
): Promise<void> {
  const [rawName, flags] = splitFirstWord(rest)
  const name = normalizeName(rawName)
  if (!name) return invalidName(ctx, sessionID, rawName)
  if (!flags.split(/\s+/).includes("--yes")) {
    await notify(ctx, sessionID, {
      description: `Para borrar «${name}» definitivamente ejecuta: /contexts purge ${name} --yes`,
      text: `Borrado definitivo de «${name}» pendiente de confirmación.`,
    })
    return
  }
  const purged = deps.store.purge(name)
  if (!purged) {
    await notify(ctx, sessionID, {
      description: `No existe el contexto «${name}».`,
      text: `No existe el contexto «${name}».`,
    })
    return
  }
  await removeEntry(ctx, sessionID, name)
  await notify(ctx, sessionID, {
    description: `Contexto «${name}» eliminado definitivamente.`,
    text: `El contexto global «${name}» se eliminó.`,
  })
}

async function describeContext(
  ctx: Plugin.Context,
  deps: CommandDeps,
  sessionID: string,
  rest: string,
): Promise<void> {
  const [rawName, description] = splitFirstWord(rest)
  const name = normalizeName(rawName)
  if (!name) return invalidName(ctx, sessionID, rawName)
  const context = deps.store.find(name)
  if (!context) {
    await notify(ctx, sessionID, {
      description: `No existe el contexto «${name}».`,
      text: `No existe el contexto «${name}».`,
    })
    return
  }
  const text = description.trim()
  if (!text) {
    await notify(ctx, sessionID, {
      description: `Uso: /contexts describe ${name} <descripción corta>`,
      text: "Falta la descripción del contexto.",
    })
    return
  }
  deps.store.setDescription(context.id, truncateBytes(text, 500))
  await deps.sync.sync(ctx, sessionID, { force: true })
  await notify(ctx, sessionID, {
    description: `Descripción de «${name}» actualizada.`,
    text: `El contexto global «${name}» tiene nueva descripción.`,
  })
}

function invalidName(ctx: Plugin.Context, sessionID: string, rawName: string): Promise<void> {
  return notify(ctx, sessionID, {
    description: `Nombre inválido: «${oneLine(rawName, 60)}».`,
    text: "Nombre de contexto inválido.",
  })
}

// ---------------------------------------------------------------------------
// /use-context and /unuse-context
// ---------------------------------------------------------------------------

async function useContext(ctx: Plugin.Context, deps: CommandDeps, input: Invocation): Promise<void> {
  const names = splitNames(input.prompt.text)
  if (names.length === 0) {
    const content = renderIndex(deps.store.list(), { maxBytes: 2_000, maxEntries: 20 })
    await notify(ctx, input.sessionID, {
      description: content
        ? `Uso: /use-context <nombre> [<nombre>...]\n\n${content}`
        : "No hay contextos que adjuntar. Crea uno con /add-context <nombre> [texto].",
      text: "Uso de /use-context.",
    })
    return
  }

  const attached: string[] = []
  const missing: string[] = []
  for (const raw of names) {
    const name = normalizeName(raw)
    if (!name) {
      missing.push(raw)
      continue
    }
    const context = deps.store.find(name)
    if (!context) {
      missing.push(name)
      continue
    }
    const rendered = deps.sync.render(context)
    const value = fitEntryValue(rendered, limits.entryBytes)
    await ctx.session.instructions.entry.put({ sessionID: input.sessionID, key: contextKey(name), value })
    attached.push(`${name} (~${approxTokens(value)} tok)`)
  }

  const lines: string[] = []
  if (attached.length > 0) lines.push(`Adjuntados: ${attached.join(", ")}.`)
  if (missing.length > 0) lines.push(`No encontrados: ${missing.join(", ")}.`)
  await notify(ctx, input.sessionID, {
    description: lines.join(" "),
    text: `Contextos globales adjuntados: ${attached.map((entry) => entry.split(" (")[0]).join(", ") || "ninguno"}.`,
  })
}

async function unuseContext(ctx: Plugin.Context, input: Invocation): Promise<void> {
  const names = splitNames(input.prompt.text)
  if (names.length === 0) {
    await notify(ctx, input.sessionID, {
      description: "Uso: /unuse-context <nombre> [<nombre>...]",
      text: "Uso de /unuse-context.",
    })
    return
  }

  const removed: string[] = []
  for (const raw of names) {
    const name = normalizeName(raw)
    if (!name) continue
    await ctx.session.instructions.entry.remove({ sessionID: input.sessionID, key: contextKey(name) })
    removed.push(name)
  }
  await notify(ctx, input.sessionID, {
    description: removed.length > 0 ? `Retirados: ${removed.join(", ")}.` : "No se retiró ningún contexto.",
    text: `Contextos globales retirados: ${removed.join(", ") || "ninguno"}.`,
  })
}

function splitNames(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/\s+/)
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ]
}

async function removeEntry(ctx: Plugin.Context, sessionID: string, name: string): Promise<void> {
  try {
    await ctx.session.instructions.entry.remove({ sessionID, key: contextKey(name) })
  } catch (error) {
    console.warn("[global-contexts] no se pudo retirar la entrada", errorText(error))
  }
}

async function safeEntries(
  ctx: Plugin.Context,
  sessionID: string,
): Promise<readonly { key: string; value: unknown }[]> {
  try {
    return await ctx.session.instructions.entry.list({ sessionID })
  } catch {
    return []
  }
}

// ---------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------

async function usage(ctx: Plugin.Context, deps: CommandDeps, sessionID: string): Promise<void> {
  const list = deps.store.list()
  const lines = [
    "Uso:",
    "  /add-context <nombre>            resumen incremental de esta sesión",
    "  /add-context <nombre> <texto>    añade el texto literal (sin usar modelo)",
    "  /contexts [nombre|--history|--trash|rm|restore|purge|describe]",
    "  /use-context <nombre>...         inyecta contextos en esta sesión",
    "  /unuse-context <nombre>...       los retira",
  ]
  if (list.length > 0) {
    lines.push("", `Disponibles: ${list.map((context) => context.name).join(", ")}`)
  }
  await notify(ctx, sessionID, {
    description: lines.join("\n"),
    text: "Ayuda de contextos globales.",
  })
}
