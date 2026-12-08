import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

import type { Auth } from './claude.ts'
import { SERVER_NAMES, type Account, type Local } from './config.ts'
import { inTurn, readIfThere, writeJson } from './fsutil.ts'

// A local account is Claude Code with its own config folder, pointed at a model this machine
// serves (Ollama or Splash, both of which speak Anthropic's API). The pointing is in that folder's settings.json,
// not in the environment Hopper passes, so everything run with the folder uses it: --bg, attach,
// -p, and `claude` typed by hand. Hopper never starts or stops the server; it only asks it.

// What a local account's server says, shown where a login shows its plan.
export type LocalStatus = {
  model: string
  // Why it can't run work, when it can't.
  reason?: string
  // The server isn't running: the usual state, since it's only started when wanted, so shown
  // quietly rather than as a problem.
  offline?: boolean
  // While the model is in memory: the window it was loaded with, how much memory it holds, and
  // when the server lets it go if nothing uses it.
  loaded?: { context: number; bytes: number; expiresAt: string | null }
}

// Every model alias maps to the local model, so Claude Code's own side calls (titles, subagents)
// stay on the machine too.
export function localEnv(local: Local): Record<string, string> {
  return {
    ANTHROPIC_BASE_URL: local.baseUrl,
    // The server doesn't check it; with a token set, Claude Code counts itself signed in.
    ANTHROPIC_AUTH_TOKEN: local.server,
    ANTHROPIC_MODEL: local.model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: local.model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: local.model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: local.model,
    ANTHROPIC_SMALL_FAST_MODEL: local.model,
    CLAUDE_CODE_SUBAGENT_MODEL: local.model,
    // Claude Code doesn't know the model, so it would assume a 200k window and not compact in
    // time; past the server's window, the server drops the start of the conversation unsaid.
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(local.context),
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(local.context),
    // No telemetry or update checks from a folder that has no login to send them for.
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  }
}

export const settingsPath = (configDir: string) => join(configDir, 'settings.json')

// Puts localEnv into the folder's settings.json, keeping whatever else is there, and writes
// only when something changed. A settings file that doesn't parse is left alone: it's yours.
export async function writeLocalSettings(configDir: string, local: Local): Promise<void> {
  const path = settingsPath(configDir)
  await mkdir(configDir, { recursive: true })
  await inTurn(path, async () => {
    const text = await readIfThere(path)
    let settings: Record<string, unknown>
    try {
      settings = text ? (JSON.parse(text) as Record<string, unknown>) : {}
    } catch {
      throw new Error(`${path} isn't JSON; fix it and Hopper will add the local model's settings`)
    }
    const env = { ...(settings['env'] as Record<string, string> | undefined), ...localEnv(local) }
    const next = { ...settings, env }
    if (JSON.stringify(next) !== JSON.stringify(settings)) await writeJson(path, next)
  })
}

type Fetch = typeof fetch

// Ollama names a model "name:tag", and "name" alone means "name:latest".
const sameModel = (a: string, b: string) => a === b || a === `${b}:latest` || b === `${a}:latest`

async function getJson(fetcher: Fetch, url: string): Promise<Record<string, unknown>> {
  const res = await fetcher(url, { signal: AbortSignal.timeout(3000) })
  if (!res.ok) throw new Error(`${res.status}`)
  return (await res.json()) as Record<string, unknown>
}

// Whether the server answers and has the model. Never throws: a server that's down is a state
// to show, not an error, and it must stop work being routed here as soon as it's noticed.
export async function localStatus(local: Local, fetcher: Fetch = fetch): Promise<LocalStatus> {
  return local.server === 'splash' ? splashStatus(local, fetcher) : ollamaStatus(local, fetcher)
}

const offline = (local: Local): LocalStatus => ({
  model: local.model,
  reason: `${SERVER_NAMES[local.server]} isn't running at ${local.baseUrl}`,
  offline: true,
})

const records = (x: unknown) =>
  (Array.isArray(x) ? x : []).map((m) => (m ?? {}) as Record<string, unknown>)

// Ollama lists what it has (/api/tags) and, apart, what it has loaded (/api/ps).
async function ollamaStatus(local: Local, fetcher: Fetch): Promise<LocalStatus> {
  const status: LocalStatus = { model: local.model }
  let tags: Record<string, unknown>
  try {
    tags = await getJson(fetcher, `${local.baseUrl}/api/tags`)
  } catch {
    return offline(local)
  }
  const names = records(tags['models']).map((m) => String(m['name'] ?? ''))
  if (!names.some((n) => sameModel(n, local.model)))
    return { ...status, reason: `Ollama has no ${local.model} yet` }
  try {
    const ps = await getJson(fetcher, `${local.baseUrl}/api/ps`)
    const m = records(ps['models']).find((x) => sameModel(String(x['name'] ?? ''), local.model))
    if (m)
      status.loaded = {
        context: typeof m['context_length'] === 'number' ? m['context_length'] : 0,
        bytes: typeof m['size_vram'] === 'number' ? m['size_vram'] : 0,
        expiresAt: typeof m['expires_at'] === 'string' ? m['expires_at'] : null,
      }
  } catch {
    // What's loaded is only shown; the model being there is what matters.
  }
  return status
}

// Splash serves the one model it was started with, loaded for as long as it runs. /v1/models
// names it, by the --model it was given, with its window; /metrics says the memory it holds.
async function splashStatus(local: Local, fetcher: Fetch): Promise<LocalStatus> {
  const status: LocalStatus = { model: local.model }
  let models: Record<string, unknown>
  try {
    models = await getJson(fetcher, `${local.baseUrl}/v1/models`)
  } catch {
    return offline(local)
  }
  const served = records(models['data'])
  const m = served.find((x) => x['id'] === local.model)
  if (!m) {
    const other = served[0]?.['id']
    return {
      ...status,
      reason: other
        ? `Splash is serving ${String(other)}, not ${local.model}`
        : `Splash has no ${local.model}`,
    }
  }
  status.loaded = {
    context: typeof m['context_length'] === 'number' ? m['context_length'] : 0,
    bytes: await splashBytes(local, fetcher),
    expiresAt: null,
  }
  return status
}

// The memory Splash holds: the sum of what each of its accounts (weights, KV cache, and the
// rest) has now. 0 when it doesn't say.
async function splashBytes(local: Local, fetcher: Fetch): Promise<number> {
  try {
    const res = await fetcher(`${local.baseUrl}/metrics`, { signal: AbortSignal.timeout(3000) })
    if (!res.ok) return 0
    let total = 0
    for (const line of (await res.text()).split('\n')) {
      const hit = /^splash_memory_account_bytes\{[^}]*measure="current"[^}]*\}\s+([0-9.e+]+)/.exec(
        line,
      )
      if (hit) total += Number(hit[1]) || 0
    }
    return total
  } catch {
    return 0
  }
}

// A local account's stand-in for `claude auth status`: its folder set up, its server asked.
export async function localAuth(
  account: Account & { local: Local },
  fetcher: Fetch = fetch,
): Promise<Auth> {
  if (account.configDir) await writeLocalSettings(account.configDir, account.local)
  const local = await localStatus(account.local, fetcher)
  return { loggedIn: !local.reason, local }
}
