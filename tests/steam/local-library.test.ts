import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readAppInfoNamesForRoot } from '@core/steam/appinfo'
import { inspectRoot } from '@core/steam/discovery'
import { readLocalSteamLibrary } from '@core/steam/local-library'
import { isSteamAppId } from '@core/steam/vdf-files'

let workDir: string

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'ssm-steam-library-'))
})

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true })
})

function write(root: string, relative: string, content: string | Buffer): void {
  const path = join(root, relative)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

function manifest(root: string, appId: number, name: string): void {
  write(root, 'steamapps/appmanifest_' + appId + '.acf', '"AppState"\n{\n "appid" "' + appId + '"\n "name" "' + name + '"\n}')
}

function history(root: string, accountId: number, records: string): void {
  write(root, 'userdata/' + accountId + '/config/localconfig.vdf', [
    '"UserLocalConfigStore"', '{', '"Software"', '{', '"Valve"', '{', '"Steam"', '{', '"Apps"', '{',
    records, '}', '}', '}', '}', '}'
  ].join('\n'))
}

function playtime(appId: string, fields: Record<string, string>): string {
  const properties = Object.entries(fields).map(([key, value]) => '"' + key + '" "' + value + '"')
  return ['"' + appId + '"', '{', ...properties, '}'].join('\n')
}

function appInfo(entries: readonly { id: number; name: string; type: string }[]): Buffer {
  const keys = ['appinfo', 'common', 'name', 'type']
  const key = (valueType: number, index: number) => Buffer.from([valueType, index, 0, 0, 0])
  const apps = entries.map(({ id, name, type }) => {
    const data = Buffer.concat([
      key(0, 0), key(0, 1),
      key(1, 2), Buffer.from(name + '\0'),
      key(1, 3), Buffer.from(type + '\0'),
      Buffer.from([8, 8, 8])
    ])
    const header = Buffer.alloc(68)
    header.writeUInt32LE(id)
    header.writeUInt32LE(60 + data.length, 4)
    return Buffer.concat([header, data])
  })
  const header = Buffer.alloc(16)
  header.writeUInt32LE(0x07564429)
  header.writeUInt32LE(1, 4)
  header.writeBigUInt64LE(BigInt(16 + apps.reduce((size, app) => size + app.length, 0) + 4), 8)
  return Buffer.concat([
    header, ...apps, Buffer.alloc(4), Buffer.from([keys.length, 0, 0, 0]), Buffer.from(keys.join('\0') + '\0')
  ])
}

describe('读取本机 Steam 游戏库', () => {
  it('合并游戏库和多账号历史，保留跨盘安装和可启动状态，回退到本地封面', async () => {
    const main = join(workDir, 'main')
    const otherDisk = join(workDir, 'other-disk')
    const offline = join(workDir, 'offline')
    write(main, 'steam.exe', '')
    const libraryPath = otherDisk.replace(/\\/g, '/')
    write(main, 'steamapps/libraryfolders.vdf', '"libraryfolders"\n{\n "1"\n {\n "path" "' + libraryPath + '"\n }\n}')
    manifest(otherDisk, 10, '已安装游戏')
    manifest(main, 40, '运行时工具')
    manifest(offline, 30, '离线清单的游戏')
    history(main, 111, [
      playtime('10', { lastplayed: '1700000000', Playtime: '120' }),
      playtime('20', { LastPlayed: '1700000001', Playtime: '0' }),
      playtime('50', { LastPlayed: '0', Playtime: '0' })
    ].join('\n'))
    history(main, 222, playtime('10', { LastPlayed: '1700000002', Playtime: '30' }))
    history(offline, 111, playtime('10', { LastPlayed: '1700000003', Playtime: '135' }))
    write(main, 'appcache/appinfo.vdf', appInfo([
      { id: 10, name: '客户端缓存名', type: 'game' },
      { id: 20, name: '历史游戏', type: 'Game' },
      { id: 40, name: '运行时组件', type: 'Tool' }
    ]))
    write(main, 'appcache/librarycache/10/header.jpg', '')
    write(main, 'appcache/librarycache/20_library_hero.jpg', '')
    write(main, 'appcache/librarycache/30.jpg', '')

    const library = await readLocalSteamLibrary([inspectRoot(main, 'registry'), inspectRoot(offline, 'manual')])
    expect(library.accounts.map(({ accountId }) => accountId)).toEqual(['111', '222'])
    const games = new Map(library.games.map((game) => [game.appId, game]))
    expect([...games.keys()].sort()).toEqual(['10', '20', '30'])
    expect(games.get('10')).toMatchObject({
      name: '已安装游戏',
      installed: true,
      canLaunch: true,
      cover: { rootPath: main, relativePath: 'appcache/librarycache/10/header.jpg' },
      playByAccount: new Map([
        ['111', { lastPlayedAt: '2023-11-14T22:13:23.000Z', playtimeMinutes: 135 }],
        ['222', { lastPlayedAt: '2023-11-14T22:13:22.000Z', playtimeMinutes: 30 }]
      ])
    })
    expect(games.get('20')).toMatchObject({
      name: '历史游戏',
      installed: false,
      canLaunch: false,
      cover: { rootPath: main, relativePath: 'appcache/librarycache/20_library_hero.jpg' },
      playByAccount: new Map([['111', { lastPlayedAt: '2023-11-14T22:13:21.000Z', playtimeMinutes: 0 }]])
    })
    expect(games.get('30')).toMatchObject({ installed: true, canLaunch: false, cover: null })
    expect(readAppInfoNamesForRoot(main).get('20')).toBe('历史游戏')
  })

  it('缓存不存在或损坏时仍能读安装清单，拒绝无效 AppID', async () => {
    const root = join(workDir, 'steam')
    manifest(root, 40, '安装清单名称')
    history(root, 55, [
      playtime('40', { LastPlayed: '4294967296', Playtime: '-1' }),
      playtime('4294967296', { Playtime: '60' })
    ].join('\n'))
    write(root, 'appcache/appinfo.vdf', Buffer.from([0x29, 0x44, 0x56, 0x07]))
    const library = await readLocalSteamLibrary([inspectRoot(root, 'manual')])
    expect(library.games).toEqual([{
      appId: '40',
      name: '安装清单名称',
      installed: true,
      canLaunch: false,
      cover: null,
      playByAccount: new Map()
    }])
    expect(['0', '01', '-1', '4294967296', '234?go'].some(isSteamAppId)).toBe(false)
    expect(isSteamAppId('4294967295')).toBe(true)
  })
})
