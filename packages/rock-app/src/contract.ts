import {createContext, type ReactNode} from 'react'
export type Page = 'library'|'projects'|'statistics'|'surveys'|'review'|'explore'|'logbook'|'collections'|'guidebooks'|'topos'|'offline'|'work'|'discovery'|'paths'|'osm'|'admin'|'edit'|'add'|'draw'|'ingest'|'ai-routing'|'log'|'preferences'|'photos'|'position'|'mywork'|'lead'|'ground'|'area'|'activity'|'terrain'
export interface Access {
 user: {id:string;displayName:string}
 development: boolean
 actions: string[] // effective permissions, e.g. rockdev.topo.draw, rockdev.admin, catalog.community.curate
 ingest: null | {view:true; review:boolean; operate:boolean; configure:boolean}
}
export interface Context {
 renderProblem?:(id:string,visibleDescription?:string)=>ReactNode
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
 /** Present only while reading saved data. Checks an exact detail in the unlocked session. */
 hasSavedDetail?:(id:string,kind:string)=>boolean
 /** Save work on this device and let it be delivered by itself. Absent where nothing can be saved (no account). */
 contribute?:(input:ContributionRequest)=>Promise<ContributionResult>
 /** Library on this device. Absent where nothing can be saved (no account). */
 library?:Library
 /** New places saved on this device and not delivered yet, for the map. Absent where nothing can be saved. */
 waiting?:{list():WaitingPlace[]; subscribe(changed:()=>void):()=>void}
}
/** A place a person created that still waits on this device, or that the service refused: it exists nowhere else. */
export interface WaitingPlace {
 /** The contribution that holds it (Activity lists it under this). */
 contribution:string
 /** Its local identity when it has one (a discovery made offline), else the contribution's. */
 id:string
 name:string
 kind:string
 point:[number,number]
 state:'WAITING'|'CONFLICT'|'REVOKED'|'REJECTED'
 photographs:number
}
/** Something saved in Library on this device. `offline` says answers were kept with it. */
export interface LibraryItem {id:string; name:string; kind:string; target?:string; areaType?:string|null; disciplineMix?:unknown; savedAt?:string; offline?:boolean}
export interface Library {
 find(id:string):Promise<LibraryItem|undefined>
 /** Save an item. `reads` are answers of the service, by request path, kept on this device and given back for the
  * same reads when there is no connection. Saving again replaces them. */
 save(item:Omit<LibraryItem,'savedAt'|'offline'>, reads?:Record<string,unknown>):Promise<LibraryItem>
 remove(id:string):Promise<void>
}

/**
 * One saved piece of work for the contribution queue. A REQUEST replays a single idempotent write, whose body carries
 * this id as its mutation identifier and the revisions it expects. A BATCH is a set of dependent offline operations
 * (a new place with its photographs) delivered through RockDev's offline synchronisation.
 */
export interface ContributionRequest {
  id: string
  kind: 'REQUEST' | 'BATCH'
  /** What the person did: "Edit details", "New boulder". */
  title: string
  target?: { id: string; name?: string }
  request?: { method: string; path: string; body: Record<string, unknown> }
  operations?: Record<string, unknown>[]
  files?: { localPhotoId: string; operationId: string; fileName: string; byteSize: number; file?: Blob }[]
  /** Local identities this creates, and local identities of earlier contributions it refers to. */
  locals?: string[]
  needs?: string[]
  /** Where to read the record's current revisions, so a refused change can be reapplied on purpose. */
  refresh?: { path: string; revisions: Record<string, string> }
  /** Wait briefly for the first delivery when a connection is available. */
  wait?: boolean
}
export interface ContributionResult {
  id: string
  state: 'WAITING' | 'DONE' | 'CONFLICT' | 'REVOKED' | 'REJECTED'
  /** Local identity → the record created for it, once delivered. */
  assigned?: Record<string, string>
  error?: string
}

/** Editing and investigation surfaces that open inside Explore, over the mounted map and record. */
export const exploreTools = ['edit','add','draw','photos','position','paths','lead','area','ground','mywork','osm','terrain'] as const satisfies readonly Page[]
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
