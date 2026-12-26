// Surveys were retired: observations, photographs and discoveries are recorded straight against a place or a map
// location. What people recorded before stays private in the encrypted storage of the device it was made on. This
// is how it is read, taken out as a file and brought back from one. Nothing here sends anything anywhere.
export type Fix = { longitude: number; latitude: number; accuracy: number; at: number }
export type Observation = { id: string; kind: string; note: string; point?: Fix; photo?: boolean }
export type Survey = { id: string; name: string; started: number; finished?: number; points: Fix[]; observations: Observation[] }

export const SURVEYS_KEY = 'surveys:v1'
export const photoKey = (id: string) => 'survey-photo:' + id
export const SURVEY_EXPORT = 'rockdb.surveys-export.v1'
const PHOTO = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/u
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u
/** A 12 MB photograph, as its text form. */
const PHOTO_LIMIT = 17_000_000

const xml = (value: string) => value.replace(/[<>&"']/gu, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!)
const position = (p: Fix) => [p.longitude, p.latitude]

/** The track and the observations of one survey, as before. Photographs stay with the full export. */
export function surveyGeoJson(survey: Survey) {
  const line = survey.points.length < 2 ? [] : [{ type: 'Feature', properties: { name: survey.name }, geometry: { type: 'LineString', coordinates: survey.points.map(position) } }]
  const marks = survey.observations.map(({ point, ...properties }) => ({ type: 'Feature', properties, geometry: point ? { type: 'Point', coordinates: position(point) } : null }))
  return { type: 'FeatureCollection', features: [...line, ...marks] }
}

/** The GPS track of a survey as GPX, which the path tool imports. Observations with a position become waypoints. */
export function surveyGpx(survey: Survey) {
  const time = (at: number) => Number.isFinite(at) ? `<time>${new Date(at).toISOString()}</time>` : ''
  const waypoints = survey.observations.filter(o => o.point).map(o =>
    `<wpt lat="${o.point!.latitude}" lon="${o.point!.longitude}">${time(o.point!.at)}<name>${xml(o.kind)}</name>${o.note ? `<desc>${xml(o.note)}</desc>` : ''}</wpt>`)
  const track = survey.points.length ? `<trk><name>${xml(survey.name)}</name><trkseg>${survey.points.map(p => `<trkpt lat="${p.latitude}" lon="${p.longitude}">${time(p.at)}</trkpt>`).join('')}</trkseg></trk>` : ''
  return `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="RockDB" xmlns="http://www.topografix.com/GPX/1/1">${waypoints.join('')}${track}</gpx>`
}

/**
 * Everything on the device in one file: every survey and every photograph. Built in parts, so a device full of
 * photographs never has to hold them all as one string.
 */
export function surveyExportParts(surveys: readonly Survey[], photos: ReadonlyMap<string, string>, exportedAt: string): string[] {
  const parts = [`{"contract":${JSON.stringify(SURVEY_EXPORT)},"exportedAt":${JSON.stringify(exportedAt)},"surveys":${JSON.stringify(surveys)},"photos":{`]
  let first = true
  for (const [id, image] of photos) { parts.push(`${first ? '' : ','}${JSON.stringify(id)}:${JSON.stringify(image)}`); first = false }
  parts.push('}}')
  return parts
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
function fix(value: unknown): Fix | undefined {
  const p = value as Partial<Fix> | null
  return p && finite(p.longitude) && finite(p.latitude) && Math.abs(p.longitude) <= 180 && Math.abs(p.latitude) <= 90 && finite(p.accuracy) && finite(p.at)
    ? { longitude: p.longitude, latitude: p.latitude, accuracy: p.accuracy, at: p.at } : undefined
}
export type SurveyImport = { surveys: Survey[]; photos: Map<string, string> }
/**
 * Read an export file. It is taken as data and nothing else: every survey, position and photograph is checked, and
 * a file that is anything other than a survey export is refused whole.
 */
export function readSurveyExport(text: string): SurveyImport {
  let raw: unknown
  try { raw = JSON.parse(text) } catch { throw Error('not-an-export') }
  const file = raw as { contract?: unknown; surveys?: unknown; photos?: unknown } | null
  if (!file || file.contract !== SURVEY_EXPORT || !Array.isArray(file.surveys) || file.surveys.length > 5000 || !file.photos || typeof file.photos !== 'object') throw Error('not-an-export')
  const surveys = file.surveys.map((entry: unknown): Survey => {
    const s = entry as Partial<Survey> | null
    if (!s || typeof s.id !== 'string' || !ID.test(s.id) || typeof s.name !== 'string' || !s.name.trim() || s.name.length > 120 || !finite(s.started) ||
      (s.finished !== undefined && !finite(s.finished)) || !Array.isArray(s.points) || s.points.length > 500_000 || !Array.isArray(s.observations) || s.observations.length > 20_000) throw Error('not-an-export')
    const points = s.points.map(point => fix(point) ?? (() => { throw Error('not-an-export') })())
    const observations = s.observations.map((item: unknown): Observation => {
      const o = item as Partial<Observation> | null
      if (!o || typeof o.id !== 'string' || !ID.test(o.id) || typeof o.kind !== 'string' || o.kind.length > 40 || typeof o.note !== 'string' || o.note.length > 5000) throw Error('not-an-export')
      const point = o.point === undefined || o.point === null ? undefined : fix(o.point) ?? (() => { throw Error('not-an-export') })()
      return { id: o.id, kind: o.kind, note: o.note, ...(point ? { point } : {}), ...(o.photo ? { photo: true } : {}) }
    })
    return { id: s.id, name: s.name, started: s.started, ...(s.finished !== undefined ? { finished: s.finished } : {}), points, observations }
  })
  if (new Set(surveys.map(s => s.id)).size !== surveys.length) throw Error('not-an-export')
  const wanted = new Set(surveys.flatMap(s => s.observations.filter(o => o.photo).map(o => o.id))), photos = new Map<string, string>()
  for (const [id, image] of Object.entries(file.photos as Record<string, unknown>)) {
    // A photograph nobody's observation names is not part of any survey.
    if (!wanted.has(id)) continue
    if (typeof image !== 'string' || image.length > PHOTO_LIMIT || !PHOTO.test(image)) throw Error('not-an-export')
    photos.set(id, image)
  }
  return { surveys, photos }
}

/**
 * Bring recovered surveys beside the ones on the device. A survey already here is left exactly as it is: recovering
 * never overwrites. The surveys that were added, and the ones that were already here, are told apart.
 */
export function mergeSurveys(present: readonly Survey[], recovered: readonly Survey[]) {
  const here = new Set(present.map(s => s.id)), added = recovered.filter(s => !here.has(s.id))
  return { surveys: [...present, ...added].sort((a, b) => b.started - a.started), added, kept: recovered.length - added.length }
}
