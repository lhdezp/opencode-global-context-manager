# opencode-global-contexts

[English](./README.md) | Español

Plugin de OpenCode que guarda **contextos globales** persistentes (resúmenes de sesión y notas
manuales) en SQLite local y los inyecta solo cuando los pedís. Sirve para reutilizar el estado de un
proyecto entre sesiones sin arrastrar todo el historial y sin gastar tokens de más.

- `/add-context <nombre>` → resume la conversación nueva de esta sesión y la consolida en el contexto.
- `/add-context <nombre> <texto>` → guarda el texto literal, sin llamar al modelo (coste 0).
- `/use-context <nombre>` → inyecta el contexto consolidado en la sesión.
- `/contexts` → lista, inspecciona, describe, manda a la papelera o purga contextos.
- Herramienta `global_contexts_read` → el modelo puede leer un contexto bajo demanda.

## Instalación

```bash
opencode plugin add opencode-global-contexts@latest
```

Eso es todo. No hay que editar configuración ni crear la base de datos a mano: al cargar, el plugin
crea el SQLite en la ruta por defecto, publica el índice, registra los comandos y la herramienta.

`@latest` hace que OpenCode lo mantenga actualizado (revisa al arrancar y cada 24 h). También podés
fijar una versión (`opencode-global-contexts@0.1.0`) o instalar el nombre pelado, que queda pinneado
a lo que se instaló.

Comprobación:

```bash
opencode plugin list
```

Y el log del servidor imprime, en cada arranque:

```
[global-contexts] listo · db=…/opencode/global-contexts/contexts.db · index=on · tools=on
```

Para desactivarlo sin desinstalarlo, agregá `"-global-contexts"` a `plugins`; para sacarlo del todo,
`opencode plugin remove opencode-global-contexts`.

## Comandos

### `/add-context <nombre>`

Resume **solo los mensajes nuevos** desde la última vez que usaste ese contexto en esa sesión
(cursor por sesión y contexto) y los fusiona con el resumen anterior (modo `rolling`). Si el
resumen generado es idéntico al actual, no guarda nada y solo avanza el cursor.

El modelo que resume es el de la sesión; podés fijar otro con `summarizer`.

### `/add-context <nombre> <texto…>`

Añade una nota literal. No hay llamada al modelo, así que no cuesta tokens. Útil para fijar
decisiones, rutas, comandos o restricciones que el resumen podría perder.

### `/use-context <nombre> [<nombre>…]`

Inyecta el contexto como *instruction entry* de la sesión: resumen consolidado + últimas notas,
recortado al presupuesto de bytes configurado. A partir de ahí el modelo lo ve en cada turno de esa
sesión (y solo de esa). `/unuse-context` lo retira.

### `/contexts`

```
/contexts                      lista los contextos y su tamaño aproximado
/contexts <nombre>             muestra el contenido que se inyectaría
/contexts <nombre> --history   añade las entradas crudas (auditoría)
/contexts describe <nombre> <descripción>
/contexts rm <nombre>          papelera (recuperable)
/contexts --trash              lista la papelera
/contexts restore <nombre>
/contexts purge <nombre> --yes borrado definitivo
```

## Presupuesto de tokens

La inyección fija es pequeña a propósito:

- **Índice** (`global.contexts.index`): nombres y descripciones, ~1 KB por defecto (≈250 tokens).
  Se refresca solo cuando cambia el catálogo.
- **Contexto adjunto**: `state.maxBytes`, 6 KB por defecto (≈1.5k tokens), incluyendo resumen y
  notas. Las notas se recortan primero; el resumen tiene reserva propia.
- **Herramienta `global_contexts_read`**: 4 líneas de descripción. Solo se paga cuando el modelo la
  usa, y devuelve como mucho `state.maxBytes × 4`.

El resumen se guarda ya recortado a `summary.maxWords`; el historial completo queda en SQLite y no
se inyecta nunca.

## Configuración

Todas las opciones son opcionales.

```json
{
  "plugins": [
    {
      "package": "opencode-global-contexts@latest",
      "options": {
        "database": "~/.local/share/opencode/global-contexts/contexts.db",
        "summarizer": { "providerID": "omniroute", "modelID": "gemini/gemini-3.8-flash" },
        "summary": {
          "language": "es",
          "maxWords": 400,
          "maxTranscriptChars": 32000,
          "includeTools": false,
          "instructions": "Instrucciones propias. Placeholders: {language}, {maxWords}"
        },
        "state": {
          "mode": "rolling",
          "maxBytes": 6144,
          "maxNoteBytes": 2048,
          "maxNoteCharsPerItem": 4000
        },
        "index": { "enabled": true, "maxBytes": 1024, "maxEntries": 12 },
        "tools": { "enabled": true },
        "history": { "keep": 50 },
        "notify": { "previewChars": 300 }
      }
    }
  ]
}
```

| Opción | Por defecto | Efecto |
| --- | --- | --- |
| `database` | `$XDG_DATA_HOME/opencode/global-contexts/contexts.db` | Ruta del SQLite. También `OPENCODE_GLOBAL_CONTEXTS_DB`. |
| `summarizer` | modelo de la sesión | Modelo usado por `/add-context <nombre>`. |
| `summary.language` | `es` | Idioma del resumen. |
| `summary.maxWords` | `400` | Tope de palabras del resumen guardado. |
| `summary.maxTranscriptChars` | `32000` | Recorte del transcript enviado al modelo. |
| `summary.includeTools` | `false` | Incluye resúmenes de llamadas a herramientas. |
| `summary.instructions` | prompt interno | Sustituye el prompt del resumidor. |
| `state.mode` | `rolling` | `rolling` consolida; `append` acumula resúmenes independientes. |
| `state.maxBytes` | `6144` | Presupuesto del contexto inyectado. |
| `state.maxNoteBytes` | `2048` | Presupuesto de la sección de notas. |
| `state.maxNoteCharsPerItem` | `4000` | Límite por nota literal. |
| `index.enabled` | `true` | Publica el índice compacto en cada sesión. |
| `index.maxBytes` | `1024` | Presupuesto del índice. |
| `index.maxEntries` | `12` | Nombres listados en el índice. |
| `tools.enabled` | `true` | Registra `global_contexts_read`. |
| `history.keep` | `50` | Resúmenes históricos conservados por contexto. |
| `notify.previewChars` | `300` | Caracteres de la vista previa en el TUI. |

## Cómo funciona

- **SQLite** (`bun:sqlite`, WAL) con `contexts`, `items`, `summary_cursors` y `meta`. Los resúmenes
  viven en `contexts.summary` (lo consolidado); cada ejecución queda auditada en `items`.
- **Cursor por sesión**: `/add-context` resume el delta desde el último mensaje ya incorporado, así
  que repetirlo no duplica trabajo ni gasta tokens de más.
- **Sincronización perezosa**: un hook de prompt compara un único entero (`data_version`). Si no
  cambió nada, no hay RPC ni escritura de entradas.
- **Feedback** con `session.synthetic({ resume: false })`: visible en el TUI, no despierta al modelo
  ni abre un turno.
- **Borrado suave** por defecto: `rm` marca `deleted_at`, `purge` borra en cascada.
- **Búsqueda** con FTS5 cuando está disponible, con `LIKE` como respaldo.

## Desarrollo

```bash
pnpm install       # instala dev deps (bun, typescript, @types/bun)
pnpm test          # bun test
pnpm run check     # tsc --noEmit
pnpm test:watch
```

Para probar el checkout local, apuntá la config global (`~/.config/opencode/opencode.json`) al
directorio del paquete:

```json
{
  "plugins": [{ "package": "/ruta/absoluta/al/plugin", "options": {} }]
}
```

Para validar el paquete tal como lo recibe un usuario, revisá primero el tarball:

```bash
npm pack --dry-run
```

`opencode plugin add` no acepta tarballs, así que para la prueba real publicá un prerelease y
instalalo por tag:

```bash
npm publish --tag next
opencode plugin add opencode-global-contexts@next
```

`npm publish` sube el tarball tal cual y no corre verificaciones, así que ejecutá `pnpm run check` y
`pnpm test` antes de publicar cuando tengas las dev deps instaladas.

`pnpm-workspace.yaml` autoriza el script de instalación del paquete `bun` (`allowBuilds`), que es
quien aporta el runtime usado por los tests. Si pnpm se queja de builds ignorados, ejecutá
`pnpm approve-builds`.

Estructura:

```
src/index.ts       entrada del plugin (id + setup)
src/config.ts      opciones y valores por defecto
src/db.ts          esquema y acceso a SQLite
src/transcript.ts  extracción del delta de conversación
src/summary.ts     prompt y limpieza del resumen
src/render.ts      render con presupuesto de bytes
src/sync.ts        instruction entries por sesión
src/commands.ts    /add-context, /contexts, /use-context, /unuse-context
src/tool.ts        global_contexts_read
```

## Limitaciones

- Las instruction entries de OpenCode admiten hasta 256 KB, pero el plugin no pasa de
  `state.maxBytes` por contexto para no inflar el prompt.
- No hay transferencia masiva: cada contexto se adjunta explícitamente con `/use-context`.
- `bun:sqlite` requiere el runtime de Bun que usa OpenCode; no funciona en un Node plano.
