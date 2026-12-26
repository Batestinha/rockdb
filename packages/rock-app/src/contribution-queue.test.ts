import test from 'node:test'
import assert from 'node:assert/strict'
import {afterInterruption, afterReceipt, afterRequest, assignments, backoff, blocker, deliverable, discard, enqueue, nextRetry,
  pendingPatch, prune, rebase, resolve, summary, validate, waitingPlaces, type Contribution, type NewContribution} from './contribution-queue.ts'

let counter = 0
const uuid = () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`
const rock = uuid(), other = uuid()
const patch = (target = rock, fields: Record<string, unknown> = {name: 'Stone'}, expectedRevision = 3): NewContribution => {
  const id = uuid()
  return {id, kind: 'REQUEST', title: 'Edit details', target: {id: target, name: 'Stone'},
    request: {method: 'PATCH', path: '/development/v1/rockdev/climbing/records/' + target, body: {mutationId: id, expectedRevision, reset: [], patch: fields}}}
}
const at = '2026-12-25T10:00:00.000Z', t0 = Date.parse(at)

test('a contribution must carry the identity the service deduplicates by', () => {
  assert.equal(validate(patch()), null)
  const stranger = patch(); stranger.request!.body.mutationId = uuid()
  assert.match(validate(stranger)!, /mutation identifier/)
  assert.match(validate({...patch(), request: {method: 'GET', path: '/development/v1/rockdev/x', body: {}}})!, /mutation identifier/)
  const outside = patch(); outside.request!.path = '/v1/logbook/entries/x'
  assert.match(validate(outside)!, /mutation identifier/)
  const a = uuid(), b = uuid()
  assert.equal(validate({id: uuid(), kind: 'BATCH', title: 'New boulder', operations: [{operationId: a, kind: 'BOULDER_CREATE'}, {operationId: b, kind: 'PHOTO_ADD', dependsOn: [a]}]}), null)
  assert.match(validate({id: uuid(), kind: 'BATCH', title: 'New boulder', operations: [{operationId: b, kind: 'PHOTO_ADD', dependsOn: [a]}, {operationId: a, kind: 'BOULDER_CREATE'}]})!, /earlier/)
  assert.match(validate({id: uuid(), kind: 'BATCH', title: 'New boulder', operations: [{operationId: a, kind: 'X'}, {operationId: a, kind: 'Y'}]})!, /own identity/)
  assert.match(validate({id: uuid(), kind: 'BATCH', title: 'x', operations: [{operationId: a, kind: 'X'}], files: [{localPhotoId: uuid(), operationId: b, fileName: 'a.jpg', byteSize: 4}]})!, /belong/)
})

test('unsent edits of one record arrive as a single mutation against the revision that was seen', () => {
  let list = enqueue([], patch(rock, {name: 'Stone'}), at)
  const second = patch(rock, {description: 'Tall'}, 3)
  list = enqueue(list, second, '2026-12-25T10:05:00.000Z')
  assert.equal(list.length, 1)
  assert.equal(list[0]!.id, second.id)
  assert.deepEqual(list[0]!.request!.body, {mutationId: second.id, expectedRevision: 3, reset: [], patch: {name: 'Stone', description: 'Tall'}})
  assert.equal(list[0]!.createdAt, at, 'It keeps its place in the order')
  // The same save twice is one contribution.
  assert.equal(enqueue(list, second, at).length, 1)
  // Once something may have reached the service its content is fixed: a later edit is a new contribution that waits.
  list = [afterRequest(list[0]!, {ok: false}, t0)]
  const third = patch(rock, {name: 'Boulder'}, 3)
  list = enqueue(list, third, at)
  assert.equal(list.length, 2)
  assert.equal(blocker(list, list[1]!)?.id, second.id)
  // A move replaces an unsent move of the same place and keeps the revisions that were on screen.
  const move = (lon: number, revision: number): NewContribution => { const id = uuid(); return {id, kind: 'REQUEST', title: 'Move', target: {id: other},
    request: {method: 'POST', path: `/development/v4/rockdev/places/${other}/position`, body: {mutationId: id, expectedAggregateRevision: revision, expectedGeometryRevision: 1, location: {type: 'Point', coordinates: [lon, 38]}}}} }
  let moves = enqueue([], move(-9, 5), at)
  moves = enqueue(moves, move(-9.1, 9), at)
  assert.equal(moves.length, 1)
  assert.deepEqual((moves[0]!.request!.body.location as {coordinates: number[]}).coordinates, [-9.1, 38])
  assert.equal(moves[0]!.request!.body.expectedAggregateRevision, 5)
})

test('delivery is oldest first, one record at a time, and waits out its retry time', () => {
  let list = enqueue([], patch(rock), at)
  list = enqueue(list, patch(other, {name: 'Other'}), at)
  assert.equal(deliverable(list, t0)!.target!.id, rock)
  // No answer: the same mutation is retried later, and the independent record goes ahead meanwhile.
  list = list.map(item => item.target!.id === rock ? afterRequest(item, {ok: false}, t0) : item)
  assert.equal(list[0]!.state, 'WAITING'); assert.equal(list[0]!.attempted, true); assert.equal(list[0]!.retryAt, t0 + 5000)
  assert.equal(deliverable(list, t0)!.target!.id, other)
  assert.equal(nextRetry(list), t0 + 5000)
  list = list.map(item => item.target!.id === other ? afterRequest(item, {ok: true}, t0) : item)
  assert.equal(deliverable(list, t0), undefined)
  assert.equal(deliverable(list, t0 + 5000)!.target!.id, rock)
  assert.equal(backoff(0), 5000); assert.equal(backoff(3), 40000); assert.equal(backoff(30), 300000)
  for (const status of [401, 408, 429, 500, 503]) assert.equal(afterRequest(list[0]!, {ok: false, status}, t0).state, 'WAITING', String(status))
})

test('stale revisions, withdrawn permissions and refusals each end in their own state', () => {
  const item = enqueue([], patch(), at)[0]!
  const conflict = afterRequest(item, {ok: false, status: 409, reason: 'stale_revision', current: {revision: 7}}, t0)
  assert.equal(conflict.state, 'CONFLICT'); assert.deepEqual(conflict.current, {revision: 7}); assert.equal(conflict.retryAt, undefined)
  assert.equal(afterRequest(item, {ok: false, status: 403}, t0).state, 'REVOKED')
  for (const status of [400, 404, 410, 422, 426]) assert.equal(afterRequest(item, {ok: false, status}, t0).state, 'REJECTED', String(status))
  const done = afterRequest(item, {ok: true}, t0)
  assert.equal(done.state, 'DONE'); assert.ok(done.finishedAt)
  // A conflict holds later work on the same record; nothing overwrites what someone else saved.
  const list = enqueue([conflict], patch(rock, {name: 'Mine again'}, 3), at)
  assert.equal(deliverable(list, t0 + 1e9), undefined)
  assert.deepEqual(summary(list), {waiting: 1, attention: 1, done: 0})
  // Reapplying is explicit: a new mutation, the current revision, the same content.
  const id = uuid(), again = rebase(conflict, id, {expectedRevision: 7}, at)
  assert.equal(again.request!.body.mutationId, id); assert.equal(again.request!.body.expectedRevision, 7)
  assert.deepEqual(again.request!.body.patch, {name: 'Stone'})
  assert.throws(() => rebase(done, uuid(), {}, at), /conflicting/)
})

const discovery = () => {
  const batchId = uuid(), create = uuid(), photo = uuid(), localPlaceId = uuid(), localPhotoId = uuid()
  const input: NewContribution = {id: batchId, kind: 'BATCH', title: 'New boulder', target: {id: localPlaceId, name: 'Hidden block'}, locals: [localPlaceId, localPhotoId],
    operations: [{operationId: create, kind: 'BOULDER_CREATE', localPlaceId, name: 'Hidden block'},
      {operationId: photo, kind: 'PHOTO_ADD', localPhotoId, dependsOn: [create], boulder: {referenceKind: 'LOCAL_PLACE', localPlaceId}}],
    files: [{localPhotoId, operationId: photo, fileName: 'block.jpg', byteSize: 4}]}
  return {input, batchId, create, photo, localPlaceId, localPhotoId}
}

test('a place discovered offline, its photograph and later work on it are delivered in order, once', () => {
  const d = discovery(), placeId = uuid(), photoId = uuid()
  let list = enqueue([], d.input, at)
  // A later photograph of the same new place, saved as its own contribution, waits for the place to exist.
  const laterPhoto = uuid(), laterLocal = uuid()
  const later: NewContribution = {id: uuid(), kind: 'BATCH', title: 'Photograph', target: {id: d.localPlaceId}, needs: [d.localPlaceId], locals: [laterLocal],
    operations: [{operationId: laterPhoto, kind: 'PHOTO_ADD', localPhotoId: laterLocal, boulder: {referenceKind: 'LOCAL_PLACE', localPlaceId: d.localPlaceId}}]}
  list = enqueue(list, later, at)
  assert.equal(deliverable(list, t0)!.id, d.batchId)
  assert.equal(blocker(list, list[1]!)?.id, d.batchId)
  // First answer: the place exists, the photograph still has to be uploaded.
  let first = afterReceipt(list[0]!, {batchId: d.batchId, stage: 'RETRY_PENDING', results: [
    {operationId: d.create, status: 'APPLIED', recordId: placeId, localPlaceId: d.localPlaceId},
    {operationId: d.photo, status: 'DEFERRED', localPhotoId: d.localPhotoId, uploadIntent: {uploadUrl: 'https://photos.example/u'}}]}, t0)
  assert.equal(first.state, 'WAITING'); assert.equal(first.attempted, true)
  assert.equal(first.results![1]!.uploadIntent, undefined, 'An upload capability is never stored')
  // The connection drops during the upload: the same batch goes again later.
  first = afterInterruption(first, 'No connection', t0)
  assert.equal(first.state, 'WAITING'); assert.equal(first.id, d.batchId); assert.ok(first.retryAt! > t0)
  list = [first, list[1]!]
  assert.equal(deliverable(list, t0), undefined)
  // Second answer: committed. Replaying the same receipt changes nothing further.
  const receipt = {batchId: d.batchId, stage: 'COMMITTED' as const, results: [
    {operationId: d.create, status: 'APPLIED' as const, recordId: placeId, localPlaceId: d.localPlaceId},
    {operationId: d.photo, status: 'APPLIED' as const, recordId: photoId, localPhotoId: d.localPhotoId}]}
  const done = afterReceipt(first, receipt, t0)
  assert.equal(done.state, 'DONE'); assert.deepEqual(done.assigned, {[d.localPlaceId]: placeId, [d.localPhotoId]: photoId})
  list = [done, list[1]!]
  // The later contribution now points at the real place, and only then is it sent.
  const next = resolve(deliverable(list, t0 + 1e9)!, assignments(list))
  assert.deepEqual(next.operations![0]!.boulder, {referenceKind: 'PLACE', placeId})
  assert.equal(next.target!.id, placeId); assert.deepEqual(next.needs, [])
  assert.equal(next.operations![0]!.operationId, laterPhoto, 'Identities never change')
  // An attempted contribution is never rewritten.
  assert.deepEqual(resolve({...list[1]!, attempted: true}, assignments(list)).operations, list[1]!.operations)
})

test('a single write on a place created offline follows it to the real record', () => {
  const d = discovery(), placeId = uuid(), id = uuid()
  const stage: NewContribution = {id, kind: 'REQUEST', title: 'Change stage', target: {id: d.localPlaceId}, needs: [d.localPlaceId],
    request: {method: 'POST', path: `/development/v4/rockdev/places/${d.localPlaceId}/transitions`, body: {mutationId: id, placeId: d.localPlaceId, to: 'DEVELOPMENT_STARTED'}}}
  const list = enqueue(enqueue([], d.input, at), stage, at)
  const resolved = resolve(list[1]!, {[d.localPlaceId]: placeId})
  assert.equal(resolved.request!.path, `/development/v4/rockdev/places/${placeId}/transitions`)
  assert.deepEqual(resolved.request!.body, {mutationId: id, placeId, to: 'DEVELOPMENT_STARTED'})
})

test('a batch that needs review reports its worst outcome and keeps what was applied', () => {
  const d = discovery(), placeId = uuid()
  const item = enqueue([], d.input, at)[0]!
  const revoked = afterReceipt(item, {batchId: d.batchId, stage: 'NEEDS_REVIEW', results: [
    {operationId: d.create, status: 'APPLIED', recordId: placeId, localPlaceId: d.localPlaceId},
    {operationId: d.photo, status: 'REVOKED', reason: 'permission_denied'}]}, t0)
  assert.equal(revoked.state, 'REVOKED'); assert.equal(revoked.error, 'permission_denied')
  assert.deepEqual(revoked.assigned, {[d.localPlaceId]: placeId})
  const stale = afterReceipt(item, {batchId: d.batchId, stage: 'NEEDS_REVIEW', results: [
    {operationId: d.create, status: 'STALE', currentValue: {name: 'Theirs'}}, {operationId: d.photo, status: 'REJECTED'}]}, t0)
  assert.equal(stale.state, 'CONFLICT'); assert.deepEqual(stale.current, {name: 'Theirs'})
  assert.equal(afterReceipt(item, {batchId: d.batchId, stage: 'NEEDS_REVIEW', results: [{operationId: d.create, status: 'REJECTED', reason: 'outside_coverage'}]}, t0).state, 'REJECTED')
})

test('discarding a new place also discards the work that could only belong to it', () => {
  const d = discovery()
  const laterId = uuid(), photoOp = uuid()
  let list = enqueue([], d.input, at)
  list = enqueue(list, {id: laterId, kind: 'BATCH', title: 'Photograph', needs: [d.localPlaceId], operations: [{operationId: photoOp, kind: 'PHOTO_ADD'}]}, at)
  list = enqueue(list, patch(other), at)
  const result = discard(list, d.batchId)
  assert.deepEqual(result.removed.map(item => item.id), [d.batchId, laterId])
  assert.equal(result.list.length, 1)
  assert.equal(discard(list, uuid()).removed.length, 0)
})

test('history is bounded, open work never is, and a person offline sees their own unsent edit', () => {
  let list: Contribution[] = []
  for (let i = 0; i < 60; i++) list.push(afterRequest(enqueue([], patch(uuid()), at)[0]!, {ok: true}, t0))
  const waiting = enqueue([], patch(rock, {name: 'Renamed'}), at)[0]!
  const conflict = afterRequest(enqueue([], patch(other), at)[0]!, {ok: false, status: 409}, t0)
  list = prune([waiting, ...list, conflict])
  assert.equal(list.filter(item => item.state === 'DONE').length, 40)
  assert.ok(list.includes(waiting)); assert.ok(list.includes(conflict))
  assert.deepEqual(pendingPatch(list, '/development/v1/rockdev/climbing/records/' + rock), {name: 'Renamed'})
  assert.equal(pendingPatch(list, '/development/v1/rockdev/climbing/records/' + other), undefined)
})

test('new places this device still holds are known with their position, kind and photographs until they are delivered', () => {
  const local = uuid(), create = uuid(), photo = uuid(), later = uuid()
  const point = {type: 'Point', coordinates: [-9.1, 38.7]}
  const discovery: NewContribution = {id: uuid(), kind: 'BATCH', title: 'New · Boulder', target: {id: local, name: 'Hidden block'}, locals: [local],
    operations: [{operationId: create, kind: 'BOULDER_CREATE', localPlaceId: local, name: 'Hidden block', featureKind: 'BOULDER', location: point},
      {operationId: photo, kind: 'PHOTO_ADD', dependsOn: [create], boulder: {referenceKind: 'LOCAL_PLACE', localPlaceId: local}}]}
  const more: NewContribution = {id: uuid(), kind: 'BATCH', title: 'Photograph', target: {id: local}, needs: [local],
    operations: [{operationId: later, kind: 'PHOTO_ADD', boulder: {referenceKind: 'LOCAL_PLACE', localPlaceId: local}}]}
  const area = uuid(), cliff = uuid(), cliffId = uuid()
  const proposal: NewContribution = {id: area, kind: 'REQUEST', title: 'New · Search area', request: {method: 'POST', path: '/development/v4/rockdev/places/point-proposals',
    body: {mutationId: area, kind: 'SEARCH_AREA', name: 'North slope', location: {type: 'Point', coordinates: [-8, 40]}, radiusMetres: 80}}}
  const record: NewContribution = {id: cliff, kind: 'REQUEST', title: 'New · Cliff', request: {method: 'POST', path: '/development/v1/rockdev/climbing/records',
    body: {mutationId: cliff, record: {id: cliffId, kind: 'CLIFF', name: 'Wall', spatial: {point: {type: 'Point', coordinates: [-8.5, 39]}}}}}}
  // No position, a position that is none, an edit, and a place the service already holds: none of them is a waiting place.
  const unplaced = uuid(), broken = uuid()
  const sector: NewContribution = {id: unplaced, kind: 'REQUEST', title: 'New · Sector', request: {method: 'POST', path: '/development/v1/rockdev/climbing/records',
    body: {mutationId: unplaced, record: {id: uuid(), kind: 'SECTOR', name: 'Upper', spatial: {point: null}}}}}
  const nowhere: NewContribution = {id: broken, kind: 'REQUEST', title: 'New · Boulder', request: {method: 'POST', path: '/development/v4/rockdev/places/point-proposals',
    body: {mutationId: broken, kind: 'BOULDER', name: 'X', location: {type: 'Point', coordinates: [200, 95]}}}}
  let list: Contribution[] = []
  for (const item of [discovery, more, proposal, record, sector, nowhere, patch()]) list = enqueue(list, item, at)
  // Two new places saved to the same address stay two contributions: neither replaces the other.
  assert.equal(list.length, 7)
  assert.deepEqual(waitingPlaces(list), [
    {contribution: discovery.id, id: local, kind: 'BOULDER', point: [-9.1, 38.7], state: 'WAITING', name: 'Hidden block', photographs: 2},
    {contribution: area, id: area, kind: 'SEARCH_AREA', point: [-8, 40], state: 'WAITING', name: 'North slope', photographs: 0},
    {contribution: cliff, id: cliff, kind: 'CLIFF', point: [-8.5, 39], state: 'WAITING', name: 'Wall', photographs: 0}])
  // A refused place is still only here; a delivered one is the service's to show.
  const refused = list.map(item => item.id === area ? {...item, state: 'REJECTED' as const} : item.id === discovery.id ? {...item, state: 'DONE' as const} : item)
  assert.deepEqual(waitingPlaces(refused).map(place => [place.name, place.state]), [['North slope', 'REJECTED'], ['Wall', 'WAITING']])
})

test('only edits of one record are merged: what adds something new each time is kept one by one', () => {
  const post = (path: string, body: Record<string, unknown>): NewContribution => {
    const id = uuid()
    return {id, kind: 'REQUEST', title: 'New', request: {method: 'POST', path, body: {...body, mutationId: id}}}
  }
  const lead = '/development/v1/rockdev/leads/' + uuid() + '/findings'
  const first = post(lead, {outcome: 'INCONCLUSIVE', note: 'fog'}), second = post(lead, {outcome: 'NOT_FOUND', note: 'looked again'})
  const one = post('/development/v4/rockdev/places/point-proposals', {kind: 'BOULDER', name: 'One'})
  const two = post('/development/v4/rockdev/places/point-proposals', {kind: 'BOULDER', name: 'Two'})
  let list: Contribution[] = []
  for (const item of [first, second, one, two]) list = enqueue(list, item, at)
  assert.deepEqual(list.map(item => [item.id, item.request!.body.note ?? item.request!.body.name]),
    [[first.id, 'fog'], [second.id, 'looked again'], [one.id, 'One'], [two.id, 'Two']])
  // A replacement of one thing (PUT) is an edit like a PATCH: the later one stands, against the revision first seen.
  const put = (expectedRevision: number, ring: number): NewContribution => {
    const id = uuid()
    return {id, kind: 'REQUEST', title: 'Draw boundary', target: {id: rock}, request: {method: 'PUT', path: '/development/v1/rockdev/places/' + rock + '/boundary',
      body: {mutationId: id, expectedRevision, ring}}}
  }
  const drawn = put(4, 1), redrawn = put(4, 2)
  const edits = enqueue(enqueue([], drawn, at), redrawn, at)
  assert.equal(edits.length, 1)
  assert.deepEqual([edits[0]!.id, edits[0]!.request!.body.ring, edits[0]!.request!.body.expectedRevision], [redrawn.id, 2, 4])
})
