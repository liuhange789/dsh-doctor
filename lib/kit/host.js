/**
 * Host adapters: one place that knows how this DSH build registers tools and
 * commands, so a host API change is a single-file edit.
 */

/** Register a text-returning tool. Returns a disposer (always safe to call). */
export function registerTool(ctx, definition) {
  if (!ctx?.tools || typeof ctx.tools.register !== 'function') return () => {}
  return ctx.tools.register({
    name: definition.name,
    description: definition.description,
    parameters: definition.parameters ?? { type: 'object', additionalProperties: false, properties: {} },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
    },
    async execute(args, exec) {
      return definition.execute(args ?? {}, exec ?? {})
    },
  })
}

/** Register a slash command. Returns a disposer (always safe to call). */
export function registerCommand(ctx, definition) {
  if (!ctx?.commands || typeof ctx.commands.register !== 'function') return () => {}
  return ctx.commands.register({
    name: definition.name,
    description: definition.description,
    input: definition.input ? { hint: definition.input } : undefined,
    async handler(invocation) {
      try {
        const text = await definition.handler(String(invocation?.rawInput ?? '').trim(), invocation ?? {})
        return { kind: 'success', text: String(text ?? '') }
      } catch (error) {
        return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
      }
    },
  })
}

/** Workspace path of the running agent, else the process cwd. */
export function workspacePath(invocation) {
  return invocation?.agent?.workspace?.path ?? invocation?.agent?.cwd ?? process.cwd()
}

/** True when the host exposes a tool guard hook. */
export function supportsGuard(ctx) {
  return Boolean(ctx?.tools && typeof ctx.tools.guard === 'function')
}

/** Register a tool guard when the host supports it; no-op otherwise. */
export function registerGuard(ctx, guard) {
  if (!supportsGuard(ctx)) return { dispose: () => {}, supported: false }
  const dispose = ctx.tools.guard(guard)
  return { dispose: typeof dispose === 'function' ? dispose : () => {}, supported: true }
}

/** Structured logger that never throws when the host has no logger. */
export function createLogger(ctx, plugin) {
  const emit = (level, message) => {
    try {
      if (typeof ctx?.log === 'function') ctx.log(level, `[${plugin}] ${message}`)
    } catch {
      // Logging must never break a tool call.
    }
  }
  return {
    info: (message) => emit('info', message),
    warn: (message) => emit('warn', message),
    error: (message) => emit('error', message),
  }
}
