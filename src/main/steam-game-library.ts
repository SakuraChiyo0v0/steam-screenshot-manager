import { stat } from 'node:fs/promises'
import { extname } from 'node:path'
import { shell } from 'electron'
import { resolveExistingAssetPath } from '@core/library/asset-paths'
import { listSources } from '@core/library/index-writer'
import { discoverSteamRoots } from '@core/steam/discovery'
import { readLocalSteamLibrary, type LocalSteamGame, type LocalSteamLibrary } from '@core/steam/local-library'
import { accountKeyFor, gameKeyFor } from '@core/steam/scanner'
import { isSteamAppId, type SteamPlaytime } from '@core/steam/vdf-files'
import { AppError } from '@shared/errors'
import type { ManagedGameDto } from '@shared/managed-games'
import type { GalleryGameDto } from '@shared/types'
import { getAppContext } from './app-context'

export const STEAM_GAME_COVER_HOST = 'steam-game-cover'
type LocalCover = NonNullable<LocalSteamGame['cover']>

let pendingLibrary: Promise<LocalSteamLibrary> | null = null
let covers = new Map<string, LocalCover>()

export function loadSteamGameLibrary(): Promise<LocalSteamLibrary> {
  if (pendingLibrary) return pendingLibrary
  pendingLibrary = (async () => {
    const { database } = getAppContext()
    const roots = listSources(database.db)
      .filter((source) => source.kind !== 'image-folder')
      .map((source) => source.rootPath)
    const library = await readLocalSteamLibrary(discoverSteamRoots(roots))
    const nextCovers = new Map<string, LocalCover>()
    for (const game of library.games) {
      if (game.cover) nextCovers.set(game.appId, game.cover)
    }
    covers = nextCovers
    return library
  })().finally(() => {
    pendingLibrary = null
  })
  return pendingLibrary
}

export async function resolveSteamGameCover(pathname: string): Promise<string | null> {
  const appId = pathname.slice(1)
  if (!isSteamAppId(appId)) return null
  const cover = covers.get(appId)
  if (!cover) return null
  const path = await resolveExistingAssetPath(cover.rootPath, cover.relativePath).catch(() => null)
  if (!path || extname(path).toLowerCase() !== '.jpg') return null
  return (await stat(path).catch(() => null))?.isFile() ? path : null
}

function mostRecentPlay(records: ReadonlyMap<string, SteamPlaytime>): SteamPlaytime | null {
  let newest: SteamPlaytime | null = null
  for (const record of records.values()) {
    if (!newest ||
        (record.lastPlayedAt ?? '') > (newest.lastPlayedAt ?? '') ||
        (record.lastPlayedAt === newest.lastPlayedAt &&
          newest.playtimeMinutes === null && record.playtimeMinutes !== null)) {
      newest = record
    }
  }
  return newest
}

export function mergeManagedGames(
  indexed: readonly (GalleryGameDto & { readonly appId: string | null })[],
  localGames: readonly LocalSteamGame[],
  accountKey: string | null
): ManagedGameDto[] {
  const games = new Map<string, ManagedGameDto>(
    indexed.map((game) => [game.gameKey, {
      ...game, lastPlayedAt: null, playtimeMinutes: null, canLaunch: false
    }])
  )
  const accountId = accountKey?.startsWith('steam-') ? accountKey.slice('steam-'.length) : null
  for (const local of localGames) {
    const gameKey = gameKeyFor('steam', local.appId)
    const game = games.get(gameKey)
    const play = accountId
      ? local.playByAccount.get(accountId)
      : accountKey ? null : mostRecentPlay(local.playByAccount)
    if (!game && accountKey && !play) continue

    const fallbackName = `未知游戏（${local.appId}）`
    const indexedName = game?.name
    games.set(gameKey, {
      gameKey,
      name: indexedName && indexedName !== gameKey && indexedName !== fallbackName
        ? indexedName
        : local.name ?? fallbackName,
      appKeyLabel: gameKey,
      kind: 'steam',
      installed: local.installed,
      assetCount: game?.assetCount ?? 0,
      bytes: game?.bytes ?? 0,
      latestCapturedAt: game?.latestCapturedAt ?? null,
      coverUrl: game?.coverUrl ?? (local.cover ? `ssm-asset://${STEAM_GAME_COVER_HOST}/${local.appId}` : null),
      accounts: accountKey ? [accountKey] : [...new Set([
        ...(game?.accounts ?? []),
        ...Array.from(local.playByAccount.keys(), accountKeyFor)
      ])],
      appId: local.appId,
      lastPlayedAt: play ? play.lastPlayedAt : null,
      playtimeMinutes: play ? play.playtimeMinutes : null,
      canLaunch: local.canLaunch
    })
  }
  return [...games.values()]
}

export async function launchSteamGame(payload: unknown): Promise<void> {
  const appId = (payload as { appId?: unknown } | null)?.appId
  if (typeof appId !== 'string' || !isSteamAppId(appId)) {
    throw new AppError('IPC_INVALID_INPUT', 'Steam 游戏编号不合法')
  }
  const library = await loadSteamGameLibrary()
  if (!library.games.some((game) => game.appId === appId && game.canLaunch)) {
    throw new AppError('STEAM_GAME_NOT_INSTALLED')
  }
  try {
    await shell.openExternal(`steam://rungameid/${appId}`)
  } catch {
    throw new AppError('STEAM_LAUNCH_FAILED')
  }
}
