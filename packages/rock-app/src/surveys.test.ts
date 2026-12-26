import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeSurveys, readSurveyExport, surveyExportParts, surveyGeoJson, surveyGpx, type Survey } from './surveys.ts'

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')
const image = 'data:image/jpeg;base64,/9j/4AAQSkZJRg=='
const survey = (n: number, over: Partial<Survey> = {}): Survey => ({ id: id(n), name: 'Ridge <north> & gully', started: 1_700_000_000_000 + n, finished: 1_700_000_900_000,
  points: [{ longitude: -8.5, latitude: 40.1, accuracy: 6, at: 1_700_000_000_000 }, { longitude: -8.4995, latitude: 40.1004, accuracy: 5, at: 1_700_000_060_000 }],
  observations: [{ id: id(100 + n), kind: 'boulder', note: 'Granite block, "roof" on the east side', point: { longitude: -8.4996, latitude: 40.1003, accuracy: 4, at: 1_700_000_050_000 }, photo: true },
    { id: id(200 + n), kind: 'note', note: 'Gorse everywhere' }], ...over })

test('an export holds every survey and photograph and reads back exactly', () => {
  const surveys = [survey(1), survey(2, { finished: undefined } as Partial<Survey>)], photos = new Map([[id(101), image], [id(102), image]])
  const file = surveyExportParts(surveys, photos, '2026-12-25T20:00:00.000Z').join('')
  const read = readSurveyExport(file)
  assert.deepEqual(read.surveys, JSON.parse(JSON.stringify(surveys)))
  assert.deepEqual([...read.photos], [...photos])
  assert.equal(JSON.parse(file).exportedAt, '2026-12-25T20:00:00.000Z')
})

test('anything that is not a survey export is refused whole', () => {
  const good = () => JSON.parse(surveyExportParts([survey(1)], new Map([[id(101), image]]), 'now').join(''))
  const refuse = (change: (file: ReturnType<typeof good>) => void) => { const file = good(); change(file); assert.throws(() => readSurveyExport(JSON.stringify(file)), /not-an-export/) }
  assert.throws(() => readSurveyExport('<gpx/>'), /not-an-export/)
  assert.throws(() => readSurveyExport('null'), /not-an-export/)
  refuse(file => { file.contract = 'something.else' })
  refuse(file => { file.surveys[0].id = '../../etc' })
  refuse(file => { file.surveys[0].points[0].latitude = 91 })
  refuse(file => { file.surveys[0].points[0].longitude = 'west' })
  refuse(file => { file.surveys[0].observations[0].note = 'x'.repeat(5001) })
  refuse(file => { file.surveys.push(file.surveys[0]) })
  // A photograph must be an image and nothing that could run or link elsewhere.
  refuse(file => { file.photos[id(101)] = 'data:text/html;base64,PHNjcmlwdD4=' })
  refuse(file => { file.photos[id(101)] = 'https://example.org/photo.jpg' })
  // Extra photographs no observation names are left out, not stored.
  const extra = good(); extra.photos[id(999)] = image
  assert.deepEqual([...readSurveyExport(JSON.stringify(extra)).photos.keys()], [id(101)])
})

test('recovering adds what is missing and never overwrites what is on the device', () => {
  const mine = survey(1, { name: 'Mine, edited here' }), other = survey(3)
  const merged = mergeSurveys([mine], [survey(1, { name: 'Older copy' }), other])
  assert.deepEqual(merged.surveys.map(s => s.name), [other.name, 'Mine, edited here'])
  assert.deepEqual(merged.added, [other]); assert.equal(merged.kept, 1)
  assert.deepEqual(mergeSurveys([mine], [mine]).added, [])
})

test('a survey leaves as GeoJSON, and its track as GPX the path tool reads', () => {
  const geo = surveyGeoJson(survey(1))
  assert.deepEqual(geo.features.map(feature => feature.geometry?.type ?? null), ['LineString', 'Point', null])
  const gpx = surveyGpx(survey(1))
  assert.match(gpx, /<trk><name>Ridge &lt;north&gt; &amp; gully<\/name><trkseg><trkpt lat="40.1" lon="-8.5"><time>2023-11-14T22:13:20.000Z<\/time><\/trkpt>/)
  assert.match(gpx, /<wpt lat="40.1003" lon="-8.4996">.*<name>boulder<\/name><desc>Granite block, &quot;roof&quot; on the east side<\/desc><\/wpt>/)
  assert.equal((gpx.match(/<trkpt /g) ?? []).length, 2)
  // A survey without a track gives no empty track.
  assert.doesNotMatch(surveyGpx(survey(1, { points: [] })), /<trk>/)
})
