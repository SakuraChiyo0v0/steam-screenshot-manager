/** 按账号读取本机 Steam 的安装和游玩记录。图库索引仍由截图扫描维护。 */

import { readdir, stat } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { readAppInfoDetailsForRoot, type AppInfoDetails } from './appinfo'
import type { DiscoveredAccount, DiscoveredRoot } from './discovery'
import { collectInstalledApps } from './scanner'
import { isSteamAppId, readSteamPlaytime, type SteamPlaytime } from './vdf-files'

export interface LocalSteamCover {
  readonly rootPath: string
  readonly relativePath: string
}

export interface LocalSteamAccount {
  readonly accountId: string
  readonly name: string
}

export interface LocalSteamGame {
  readonly appId: string
  readonly name: string | null
  readonly installed: boolean
  readonly canLaunch: boolean
  readonly cover: LocalSteamCover | null
  readonly playByAccount: ReadonlyMap<string, SteamPlaytime>
}

export interface LocalSteamLibrary {
  readonly games: readonly LocalSteamGame[]
  readonly accounts: readonly LocalSteamAccount[]
}

interface GameRecord {
  appId: string
  installedName: string | null
  installed: boolean
  canLaunch: boolean
  playByAccount: Map<string, SteamPlaytime>
}

interface CoverCache {
  readonly rootPath: string
  readonly files: ReadonlySet<string>
  readonly directories: ReadonlySet<string>
}

const NON_GAME_TYPES = new Set([
  'application', 'config', 'dlc', 'driver', 'flavor', 'guide', 'hardware',
  'music', 'series', 'tool', 'video', 'workshop'
])
const COVER_DIR = 'appcache/librarycache'
const COVER_NAMES = ['header.jpg', 'library_hero.jpg'] as const

function isFile(path: string): Promise<boolean> {
  return stat(path).then((entry) => entry.isFile(), () => false)
}

async function readCoverCache(rootPath: string): Promise<CoverCache> {
  const entries = await readdir(join(rootPath, COVER_DIR), { withFileTypes: true }).catch(() => [])
  const files = new Set<string>()
  const directories = new Set<string>()
  for (const entry of entries) {
    if (entry.isDirectory()) directories.add(entry.name)
    if (entry.isFile()) files.add(entry.name)
  }
  return { rootPath, files, directories }
}

async function findCover(appId: string, caches: readonly CoverCache[]): Promise<LocalSteamCover | null> {
  for (const { rootPath, files, directories } of caches) {
    for (const file of COVER_NAMES) {
      if (directories.has(appId)) {
        const relativePath = posix.join(COVER_DIR, appId, file)
        if (await isFile(join(rootPath, relativePath))) return { rootPath, relativePath }
      }
      const flatFile = appId + '_' + file
      if (files.has(flatFile)) return { rootPath, relativePath: posix.join(COVER_DIR, flatFile) }
    }
  }
  return null
}

function playtimeForAccount(rootPath: string, accountId: string): Promise<Map<string, SteamPlaytime>> {
  const file = join(rootPath, 'userdata', accountId, 'config', 'localconfig.vdf')
  return readSteamPlaytime(file).catch(() => new Map())
}

function toAccount(account: DiscoveredAccount): LocalSteamAccount {
  return {
    accountId: account.accountId,
    name: account.personaName || account.accountName || 'Steam #' + account.accountId
  }
}

function getGame(games: Map<string, GameRecord>, appId: string): GameRecord {
  let game = games.get(appId)
  if (!game) {
    game = { appId, installedName: null, installed: false, canLaunch: false, playByAccount: new Map() }
    games.set(appId, game)
  }
  return game
}

function addPlaytime(
  games: Map<string, GameRecord>,
  accountId: string,
  playtime: ReadonlyMap<string, SteamPlaytime>
): void {
  for (const [appId, next] of playtime) {
    // Steam 也缓存了从未启动的应用。没有游玩或安装证据时，不把它当作游戏条目。
    if (!games.has(appId) && !next.lastPlayedAt && !next.playtimeMinutes) continue
    const game = getGame(games, appId)
    const previous = game.playByAccount.get(accountId)
    if (!previous || (next.lastPlayedAt ?? '') > (previous.lastPlayedAt ?? '')) {
      game.playByAccount.set(accountId, next)
    }
  }
}

function addInstalled(
  games: Map<string, GameRecord>,
  installed: ReadonlyMap<string, string | null>,
  hasClient: boolean
): void {
  for (const [appId, name] of installed) {
    if (!isSteamAppId(appId)) continue
    const game = getGame(games, appId)
    game.installedName ??= name
    game.installed = true
    game.canLaunch ||= hasClient
  }
}

function mergeAppInfo(roots: readonly ReadonlyMap<string, AppInfoDetails>[]): Map<string, AppInfoDetails> {
  const result = new Map<string, AppInfoDetails>()
  for (const root of roots) {
    for (const [appId, current] of root) {
      const previous = result.get(appId)
      result.set(appId, { name: previous?.name ?? current.name, type: previous?.type ?? current.type })
    }
  }
  return result
}

export async function readLocalSteamLibrary(
  roots: readonly DiscoveredRoot[]
): Promise<LocalSteamLibrary> {
  const activeRoots = roots.filter((root) => root.exists && root.readable)
  const rootData = await Promise.all(activeRoots.map(async (root) => {
    const accounts = root.accounts.filter((account) => isSteamAppId(account.accountId))
    const [hasClient, playtime] = await Promise.all([
      isFile(join(root.rootPath, 'steam.exe')),
      Promise.all(accounts.map((account) => playtimeForAccount(root.rootPath, account.accountId)))
    ])
    return { root, accounts, hasClient, playtime, installed: collectInstalledApps(root.rootPath) }
  }))

  const games = new Map<string, GameRecord>()
  const accounts = new Map<string, LocalSteamAccount>()
  for (const data of rootData) addInstalled(games, data.installed, data.hasClient)
  for (const data of rootData) {
    data.accounts.forEach((account, index) => {
      const existing = accounts.get(account.accountId)
      if (!existing || existing.name === 'Steam #' + account.accountId) {
        accounts.set(account.accountId, toAccount(account))
      }
      addPlaytime(games, account.accountId, data.playtime[index])
    })
  }

  if (!games.size) return { games: [], accounts: [...accounts.values()] }

  const appIds = new Set(games.keys())
  const [details, coverCaches] = await Promise.all([
    Promise.all(activeRoots.map((root) => readAppInfoDetailsForRoot(root.rootPath, appIds))),
    Promise.all(activeRoots.map((root) => readCoverCache(root.rootPath)))
  ])
  const appInfo = mergeAppInfo(details)
  const visibleGames = [...games.values()].filter((game) => {
    const type = appInfo.get(game.appId)?.type
    return !type || !NON_GAME_TYPES.has(type)
  })
  const result = await Promise.all(visibleGames.map(async (game): Promise<LocalSteamGame> => ({
    appId: game.appId,
    name: game.installedName ?? appInfo.get(game.appId)?.name ?? null,
    installed: game.installed,
    canLaunch: game.canLaunch,
    cover: await findCover(game.appId, coverCaches),
    playByAccount: game.playByAccount
  })))
  return { games: result, accounts: [...accounts.values()] }
}
