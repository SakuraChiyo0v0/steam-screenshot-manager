import type { GalleryGameDto } from './types'

export interface ManagedGameDto extends GalleryGameDto {
  readonly appId: string | null
  readonly lastPlayedAt: string | null
  readonly playtimeMinutes: number | null
  readonly canLaunch: boolean
}

export interface ManagedGameCatalogDto {
  readonly games: ManagedGameDto[]
  readonly accounts: { readonly accountKey: string; readonly label: string }[]
}
