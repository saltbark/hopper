import { homedir } from 'node:os'

import { describe, expect, it } from 'vitest'

import {
  accountColorName,
  addAccount,
  chosen,
  ConfigError,
  defaultsFor,
  OVERNIGHT_DEFAULTS,
  parseAccounts,
  parsePrefixList,
  parseSettings,
  preferFirst,
  prefixesOf,
  removeAccount,
  serializeAccounts,
  setPrefixes,
  setSetting,
  suggestName,
  type Config,
} from '../src/config.ts'

const base = (): Config => ({
  path: '/c/config.toml',
  accountsPath: '/c/accounts.toml',
  home: '/h',
  accounts: [],
  routes: [],
  overnight: OVERNIGHT_DEFAULTS,
})
const two = (): Config => {
  let c = addAccount(base(), { name: 'bh', label: 'BH', configDir: null })
  c = addAccount(c, { name: 'bh2', label: 'BH two', configDir: '/x/.claude-bh2' })
  return setPrefixes(setPrefixes(c, 'bh', ['bh/', 'meta/']), 'bh2', ['bh/'])
}

describe('settings', () => {
  it('reads home and expands ~', () => {
    expect(parseSettings('home = "~/hop"', '/c.toml').home).toBe(`${homedir()}/hop`)
  })
  it('reports TOML errors with the path', () => {
    expect(() => parseSettings('home = ', '/c.toml')).toThrow(/c\.toml/)
  })
  it('shows folders in Projects only when asked', () => {
    const read = (line: string) => parseSettings(`home = "/h"\n${line}`, '/c.toml').showFolders
    expect(read('')).toBeUndefined()
    expect(read('show_folders = "yes"')).toBe(true)
    expect(read('show_folders = true')).toBe(true)
    expect(read('show_folders = "no"')).toBeUndefined()
    expect(() => read('show_folders = "sometimes"')).toThrow(/show_folders/)
  })
  it('checks for updates unless told not to', () => {
    const read = (line: string) => parseSettings(`home = "/h"\n${line}`, '/c.toml').checkUpdates
    expect(read('')).toBeUndefined()
    expect(read('check_updates = "yes"')).toBeUndefined()
    expect(read('check_updates = "no"')).toBe(false)
    expect(read('check_updates = false')).toBe(false)
    expect(() => read('check_updates = "weekly"')).toThrow(/check_updates/)
  })

  it('reads the sound, which is optional', () => {
    expect(parseSettings('home = "/h"\nsound = "Pop"', '/c.toml').sound).toBe('Pop')
    expect(parseSettings('home = "/h"', '/c.toml').sound).toBeUndefined()
    expect(() => parseSettings('home = "/h"\nsound = 3', '/c.toml')).toThrow(/sound/)
  })
  it('reads the dim, a whole number from 0 to 80, as a number or a string', () => {
    expect(parseSettings('home = "/h"\ndim = 50', '/c.toml').dim).toBe(50)
    expect(parseSettings('home = "/h"\ndim = "0"', '/c.toml').dim).toBe(0)
    expect(parseSettings('home = "/h"', '/c.toml').dim).toBeUndefined()
    for (const bad of ['81', '-1', '12.5', '"lots"', 'true'])
      expect(() => parseSettings(`home = "/h"\ndim = ${bad}`, '/c.toml')).toThrow(/dim/)
  })
  it('reads the model and effort, which are optional', () => {
    const s = parseSettings('home = "/h"\nmodel = "sonnet"\neffort = "low"', '/c.toml')
    expect(s.model).toBe('sonnet')
    expect(s.effort).toBe('low')
    expect(parseSettings('home = "/h"', '/c.toml').model).toBeUndefined()
    expect(() => parseSettings('home = "/h"\nmodel = 3', '/c.toml')).toThrow(/model/)
  })
  it('reads where drafts are written, hopper or external', () => {
    expect(parseSettings('home = "/h"', '/c.toml').draftEditor).toBeUndefined()
    const s = parseSettings('home = "/h"\ndraft_editor = "external"', '/c.toml')
    expect(s.draftEditor).toBe('external')
    expect(() => parseSettings('home = "/h"\ndraft_editor = "nvim"', '/c.toml')).toThrow(
      /draft_editor/,
    )
  })
  it('always names a model, effort and worktree: the draft, else its project, else config, else Hopper', () => {
    expect(defaultsFor(base())).toEqual({ model: 'opus[1m]', effort: 'high', worktree: 'yes' })
    const cfg = { ...base(), model: 'sonnet' }
    expect(defaultsFor(cfg)).toEqual({ model: 'sonnet', effort: 'high', worktree: 'yes' })
    const project = { model: 'haiku', effort: 'low', worktree: 'no' }
    expect(defaultsFor(cfg, project)).toEqual({ model: 'haiku', effort: 'low', worktree: 'no' })
    expect(chosen({ model: 'fable', worktree: 'yes' }, defaultsFor(cfg, project))).toEqual({
      model: 'fable',
      effort: 'low',
      worktree: 'yes',
    })
  })
  it('reads worktree as yes or no', () => {
    expect(parseSettings('home = "/h"\nworktree = "yes"', '/c.toml').worktree).toBe('yes')
    expect(() => parseSettings('home = "/h"\nworktree = "maybe"', '/c.toml')).toThrow(/worktree/)
    expect(parseSettings('home = "/h"\nworktree = false', '/c.toml').worktree).toBe('no')
    // Only a worktree is yes or no: a model can't be a boolean.
    expect(() => parseSettings('home = "/h"\nmodel = true', '/c.toml')).toThrow(/model/)
  })
  it('sets one line and keeps the comments', () => {
    const text = '# Hopper settings.\nhome = "/h"\n\n# The sound.\n'
    const set = setSetting(text, 'sound', 'Pop')
    expect(set).toBe('# Hopper settings.\nhome = "/h"\n\n# The sound.\nsound = "Pop"\n')
    expect(setSetting(set, 'sound', 'off')).toContain('sound = "off"\n')
    expect(setSetting(set, 'sound', null)).toBe('# Hopper settings.\nhome = "/h"\n\n# The sound.\n')
    expect(setSetting(text, 'sound', null)).toBe(text)
  })
})

describe('accounts.toml', () => {
  it('round-trips accounts and routes', () => {
    const c = two()
    const back = parseAccounts(serializeAccounts(c), '/c/accounts.toml')
    expect(back).toEqual({ accounts: c.accounts, routes: c.routes })
    expect(serializeAccounts(c)).toContain('config_dir = "default"')
  })
  it('is empty when there is nothing in it', () => {
    expect(parseAccounts('', '/a.toml')).toEqual({ accounts: [], routes: [] })
  })
  it('rejects a route to an unknown account, and two default logins', () => {
    expect(() =>
      parseAccounts('[[route]]\nprefix = "bh/"\naccounts = ["nope"]\n', '/a.toml'),
    ).toThrow(/unknown account/)
    const twoDefaults =
      '[[account]]\nname = "a"\nconfig_dir = "default"\n[[account]]\nname = "b"\nconfig_dir = "default"\n'
    expect(() => parseAccounts(twoDefaults, '/a.toml')).toThrow(/only one account/)
  })
})

describe('edits', () => {
  it('refuses a taken name or a directory another account uses', () => {
    const c = two()
    expect(() => addAccount(c, { name: 'bh', label: '', configDir: '/y' })).toThrow(ConfigError)
    expect(() => addAccount(c, { name: 'pm', label: '', configDir: null })).toThrow(/default login/)
    expect(() => addAccount(c, { name: 'Bad Name', label: '', configDir: '/z' })).toThrow(
      /lowercase/,
    )
  })
  it('puts an account joining a route last, and preferFirst moves it up', () => {
    const c = two()
    expect(c.routes).toEqual([
      { prefix: 'bh/', accounts: ['bh', 'bh2'] },
      { prefix: 'meta/', accounts: ['bh'] },
    ])
    expect(preferFirst(c, 'bh2').routes[0]).toEqual({ prefix: 'bh/', accounts: ['bh2', 'bh'] })
    expect(prefixesOf(c, 'bh2')).toEqual([{ prefix: 'bh/', rank: 1 }])
  })
  it('setPrefixes takes an account off routes it no longer lists, and drops empty routes', () => {
    const c = setPrefixes(two(), 'bh', ['bh/'])
    expect(c.routes).toEqual([{ prefix: 'bh/', accounts: ['bh', 'bh2'] }])
  })
  it('gives an added account a colour nobody shows, so the others keep theirs', () => {
    // Written by hand: bh and tn name no colour, so they take blue and purple in name order.
    const c: Config = {
      ...base(),
      accounts: [
        { name: 'bh', label: 'BH', configDir: '/x/.claude-bh' },
        { name: 'pm', label: 'PM', configDir: '/x/.claude-pm', color: 'green' },
        { name: 'tn', label: 'TN', configDir: '/x/.claude-tn' },
      ],
    }
    const before = c.accounts.map((a) => accountColorName(c, a.name))
    expect(before).toEqual(['blue', 'green', 'purple'])
    const next = addAccount(c, { name: 'aa', label: 'AA', configDir: '/x/.claude-aa' })
    expect(next.accounts.map((a) => a.name)).toEqual(['aa', 'bh', 'pm', 'tn'])
    expect(next.accounts.map((a) => accountColorName(next, a.name))).toEqual(['teal', ...before])
    expect(serializeAccounts(next)).toContain('name = "aa"')
    expect(parseAccounts(serializeAccounts(next), '/c/accounts.toml').accounts[0]?.color).toBe(
      'teal',
    )
    // One it was given is kept.
    const own = addAccount(c, { name: 'ab', label: 'AB', configDir: '/y', color: 'yellow' })
    expect(accountColorName(own, 'ab')).toBe('yellow')
  })
  it('removing an account takes it off every route', () => {
    const c = removeAccount(two(), 'bh')
    expect(c.accounts.map((a) => a.name)).toEqual(['bh2'])
    expect(c.routes).toEqual([{ prefix: 'bh/', accounts: ['bh2'] }])
  })
})

describe('parsePrefixList', () => {
  it('normalises, dedupes, and reads * as everything', () => {
    expect(parsePrefixList('bh, bh/news/  meta/, bh/, *')).toEqual(['bh/', 'bh/news/', 'meta/', ''])
  })
  it('rejects things that are not prefixes', () => {
    expect(() => parsePrefixList('BH Stuff')).toThrow(ConfigError)
  })
})

describe('suggestName', () => {
  it('uses the org initials, the email, or claude, and avoids taken names', () => {
    expect(suggestName({ orgName: 'Blue Heron' }, [])).toBe('bh')
    expect(suggestName({ orgName: 'Blue Heron' }, ['bh'])).toBe('bh2')
    expect(suggestName({ orgName: 'Pinemoor' }, [])).toBe('pinemo')
    expect(suggestName({ email: 'sam@example.com' }, [])).toBe('sam')
    expect(suggestName(null, [])).toBe('claude')
  })
})

describe('providers', () => {
  it('defaults to claude-code, writes it out, and refuses one this build does not know', () => {
    const c = parseAccounts('[[account]]\nname = "bh"\n', '/a.toml')
    expect(serializeAccounts({ ...c })).toContain('provider = "claude-code"')
    expect(() =>
      parseAccounts('[[account]]\nname = "x"\nprovider = "gemini"\n', '/a.toml'),
    ).toThrow(/knows claude-code, ollama, splash/)
  })
  it('reads a local account with its defaults, and writes it back the same', () => {
    const text = [
      '[[account]]',
      'name = "lo"',
      'provider = "ollama"',
      'config_dir = "/d/lo"',
      'color = "green"',
      'model = "tern:27b"',
    ].join('\n')
    const c = parseAccounts(text, '/a.toml')
    expect(c.accounts[0]).toEqual({
      name: 'lo',
      label: 'lo',
      configDir: '/d/lo',
      provider: 'ollama',
      color: 'green',
      local: {
        server: 'ollama',
        baseUrl: 'http://localhost:11434',
        model: 'tern:27b',
        context: 131072,
        concurrency: 1,
      },
    })
    expect(parseAccounts(serializeAccounts({ ...c }), '/a.toml')).toEqual(c)
  })
  it('reads a Splash account, at Splash’s own address unless told', () => {
    const c = parseAccounts(
      '[[account]]\nname = "sp"\nprovider = "splash"\nconfig_dir = "/d/sp"\nmodel = "pm/tern:Q4"',
      '/a.toml',
    )
    expect(c.accounts[0]?.provider).toBe('splash')
    expect(c.accounts[0]?.local).toMatchObject({
      server: 'splash',
      baseUrl: 'http://127.0.0.1:8000',
      model: 'pm/tern:Q4',
    })
    expect(parseAccounts(serializeAccounts({ ...c }), '/a.toml')).toEqual(c)
  })
  it('lists local accounts after the Claude logins', () => {
    const text = [
      '[[account]]\nname = "aa"\nprovider = "ollama"\nconfig_dir = "/d/aa"\nmodel = "m"',
      '[[account]]\nname = "pm"\nconfig_dir = "/d/pm"',
      '[[account]]\nname = "bh"',
    ].join('\n')
    expect(parseAccounts(text, '/a.toml').accounts.map((a) => a.name)).toEqual(['bh', 'pm', 'aa'])
  })
  it('refuses a local account without its own folder or a model, and an unknown colour', () => {
    const bad = (lines: string[]) => () =>
      parseAccounts(['[[account]]', 'name = "lo"', ...lines].join('\n'), '/a.toml')
    expect(bad(['provider = "ollama"', 'model = "m"'])).toThrow(/config_dir of its own/)
    expect(bad(['provider = "ollama"', 'config_dir = "/d"'])).toThrow(/model's name/)
    expect(bad(['color = "mauve"'])).toThrow(/color is one of/)
  })
})

describe('the default account', () => {
  it('runs every key no other route names, and can be changed', async () => {
    const { defaultAccount, setDefaultAccount } = await import('../src/config.ts')
    const { routeFor } = await import('../src/routing.ts')
    let c = two()
    expect(defaultAccount(c)).toBeUndefined()
    c = setDefaultAccount(c, 'bh2')
    expect(defaultAccount(c)).toBe('bh2')
    expect(routeFor(c, 'pm/ledger')?.accounts).toEqual(['bh2'])
    expect(routeFor(c, 'bh/atlas')?.prefix).toBe('bh/') // a named route still wins
    c = setDefaultAccount(c, 'bh')
    expect(c.routes.find((r) => r.prefix === '')?.accounts).toEqual(['bh', 'bh2'])
    expect(() => setDefaultAccount(c, 'nope')).toThrow(/No account/)
  })
})

describe('account order', () => {
  it('keeps accounts alphabetical, as read and as added', async () => {
    const { addAccount, parseAccounts } = await import('../src/config.ts')
    const read = parseAccounts(
      '[[account]]\nname = "pm"\nconfig_dir = "~/.claude-pm"\n[[account]]\nname = "bh"\n',
      '/c/accounts.toml',
    )
    expect(read.accounts.map((a) => a.name)).toEqual(['bh', 'pm'])
    const config = { path: '', accountsPath: '', home: '', overnight: OVERNIGHT_DEFAULTS, ...read }
    const added = addAccount(config, { name: 'ax', label: 'ax', configDir: '/tmp/ax' })
    expect(added.accounts.map((a) => a.name)).toEqual(['ax', 'bh', 'pm'])
  })
})
