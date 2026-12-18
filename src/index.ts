import type { Plugin } from "@opencode/plugin"

import { registerCommands } from "./commands"
import { loadConfig } from "./config"
import { Store } from "./db"
import { errorText } from "./feedback"
import { KeyedMutex } from "./mutex"
import { SessionSync } from "./sync"
import { registerTool } from "./tool"

export default {
  id: "global-contexts",

  async setup(ctx) {
    const { config, warnings } = loadConfig(ctx.options)
    for (const warning of warnings) console.warn(`[global-contexts] ${warning}`)

    let store: Store
    try {
      store = new Store(config.database)
    } catch (error) {
      console.error(`[global-contexts] no se pudo abrir la base de datos ${config.database}`, errorText(error))
      return
    }

    const sync = new SessionSync(store, config)
    const mutex = new KeyedMutex()
    const deps = { config, store, sync, mutex }

    try {
      await registerCommands(ctx, deps)
      if (config.tools.enabled) await registerTool(ctx, deps)

      // The index is refreshed lazily: the hook is a single integer read until
      // the catalog changes, and it silently skips sessions with nothing to do.
      await ctx.session.hook("prompt", async (input) => {
        try {
          await sync.sync(ctx, input.sessionID)
        } catch (error) {
          console.warn("[global-contexts] no se pudo sincronizar la sesión", errorText(error))
        }
      })
    } catch (error) {
      console.error("[global-contexts] falló el registro del plugin", errorText(error))
      store.close()
      return
    }

    console.log(
      `[global-contexts] listo · db=${config.database} · index=${config.index.enabled ? "on" : "off"} · fts=${
        store.hasFts ? "on" : "off"
      } · tools=${config.tools.enabled ? "on" : "off"}`,
    )

    return () => {
      store.close()
    }
  },
} satisfies Plugin.Plugin
