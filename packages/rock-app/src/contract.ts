import {createContext, type ReactNode} from 'react'
export type Page = 'library'|'projects'|'statistics'|'surveys'|'review'|'explore'|'logbook'|'collections'|'guidebooks'|'topos'|'offline'|'work'|'discovery'|'paths'|'osm'|'admin'|'edit'|'add'|'draw'|'ingest'|'log'|'preferences'|'photos'|'position'|'mywork'|'lead'|'area'|'activity'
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
export const exploreTools = ['edit','add','draw','photos','position','paths','lead','area','mywork'] as const satisfies readonly Page[]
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

/** A geometry drawn on the shared map. Longitude first, as in GeoJSON. */
export type CanvasGeometry =
  | { type: 'Point'; coordinates: [number, number] }
  | { type: 'LineString'; coordinates: [number, number][] }
  | { type: 'Polygon'; coordinates: [number, number][][] }
export interface CanvasRequest {
  /** Identifies the drawing; starting the same id again keeps the work in progress. */
  id: string
  shape: 'point' | 'line' | 'polygon'
  initial?: CanvasGeometry | null | undefined
  /** What is being drawn, shown beside the canvas controls. */
  label: string
  /** Lines and outlines the pointer snaps to, such as the existing path network or the area being searched. */
  snap?: readonly (readonly [number, number][])[] | undefined
  /** Shown under the drawing for orientation; never edited. */
  reference?: readonly CanvasGeometry[] | undefined
}
export interface CanvasDrawing {
  id: string
  shape: CanvasRequest['shape']
  /** Null until the shape is complete and valid. */
  geometry: CanvasGeometry | null
  points: number
  lengthMetres: number
  areaSquareMetres: number
  issues: readonly ('TOO_FEW_POINTS' | 'SELF_INTERSECTION' | 'TOO_MANY_POINTS' | 'OUT_OF_RANGE')[]
  dirty: boolean
}
/**
 * The map canvas Explore lends to the active tool: one drawing at a time on the shared map, with vertex handles, undo,
 * redo, snapping and measurement. Tools read the result here and save it through their own service.
 */
export interface MapCanvas {
  /** False while Explore shows its list without a map. */
  available: boolean
  showMap: () => void
  drawing: CanvasDrawing | null
  start: (request: CanvasRequest) => void
  stop: (id: string) => void
  /** Replace the whole drawing, for an imported track or a typed coordinate; one undo step. */
  replace: (geometry: CanvasGeometry | null) => void
}
const idle: MapCanvas = { available: false, showMap() {}, drawing: null, start() {}, stop() {}, replace() {} }
export const MapCanvasContext = createContext<MapCanvas>(idle)
