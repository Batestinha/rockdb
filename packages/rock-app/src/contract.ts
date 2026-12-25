import type {ReactNode} from 'react'
export type Page = 'library'|'projects'|'statistics'|'surveys'|'review'|'explore'|'logbook'|'collections'|'guidebooks'|'topos'|'offline'|'work'|'discovery'|'paths'|'osm'|'admin'|'edit'|'add'|'draw'|'ingest'|'log'|'preferences'|'photos'|'mywork'|'lead'|'area'|'activity'
export interface Access {
 user: {id:string;displayName:string}
 development: boolean
 actions: string[] // effective permissions, e.g. rockdev.topo.draw, rockdev.admin, catalog.community.curate
 ingest: null | {view:true; review:boolean; operate:boolean; configure:boolean}
}
export interface Context {
 originalPreview?:(raster:string)=>string
 openOriginal?:(book:string,page:number)=>void
 access: Access
 development: boolean
 page: Page
 lang:'en'|'pt-PT'
 t:(english:string, portuguese:string)=>string
 params:URLSearchParams
 navigate:(page:Page,changes?:Record<string,string|null>,replace?:boolean)=>void
 back:()=>void
 request:<T>(path:string,init?:RequestInit)=>Promise<T>
}

/** Editing and investigation surfaces that open inside Explore, over the mounted map and record. */
export const exploreTools = ['edit','add','draw','photos','paths','lead','area','mywork'] as const satisfies readonly Page[]
export type ExploreToolPage = typeof exploreTools[number]
export function isExploreTool(page: Page): page is ExploreToolPage {
  return (exploreTools as readonly Page[]).includes(page)
}
/** What the application hands Explore to show beside (desktop) or over (phone) the map. */
export interface ExploreTool {
  page: ExploreToolPage
  title: string
  node: ReactNode
  close: () => void
}
