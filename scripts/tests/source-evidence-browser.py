#!/usr/bin/env python3
"""Replay isolated real Catalog API fixtures in the built Chromium UI.

Generate the fixture with source-publication.integration.test.ts and
ROCKDB_BROWSER_FIXTURE_OUTPUT. No request can reach production or the internet.
"""
import argparse
import copy
import hashlib
import json
import mimetypes
from pathlib import Path
import re
import time
from urllib.parse import parse_qs, urlparse
from playwright.sync_api import expect, sync_playwright


class Fixture:
    def __init__(self, root, source):
        self.root, self.source = root, source
        self.dist = root / 'apps/catalog-web/dist'
        self.image = (source.parent / 'source.png').read_bytes()
        self.data = json.loads(source.read_text())
        assert hashlib.sha256(self.image).hexdigest() == self.data['rasterSha256']
        self.policy = re.search(r'Content-Security-Policy "([^"]+)"', (root / 'ops/images/nginx.conf').read_text())[1]
        self.mode, self.role, self.raster_failure = 'member', 'curator', None
        self.prepared, self.published = set(), set()
        self.requests, self.mutations, self.unexpected = [], [], []

    def detail(self, proposal):
        state = 'after' if proposal in self.published else 'prepared' if proposal in self.prepared else 'before'
        return copy.deepcopy(self.data[state][proposal])

    def route(self, route):
        request, url = route.request, urlparse(route.request.url)
        if url.hostname != 'catalog.test':
            self.unexpected.append(request.url)
            route.abort()
            return
        path = url.path
        if not path.startswith(('/api/', '/platform-api/')):
            file = (self.dist / path.lstrip('/')).resolve()
            if path == '/' or path.startswith('/review/proposals'): file = self.dist / 'index.html'
            if file.is_relative_to(self.dist) and file.is_file():
                route.fulfill(path=str(file), content_type=mimetypes.guess_type(str(file))[0] or 'application/octet-stream',
                              headers={'content-security-policy': self.policy})
            else:
                self.unexpected.append(path)
                route.fulfill(status=404, body='missing isolated fixture')
            return
        self.requests.append(dict(method=request.method, path=path, query=url.query))
        query = parse_qs(url.query)
        limit, offset = int(query.get('limit', ['10'])[0]), int(query.get('offset', ['0'])[0])
        status, reply = 200, None
        if path == '/platform-api/v1/auth/session':
            reply = dict(authenticated=True, user=dict(id=self.data['actorId'], displayName='Synthetic Catalog ' + self.role))
        elif path.endswith('/raster') or path.endswith('/source-raster'):
            if self.mode == 'public': status, reply = 403, dict(error='members_required')
            elif self.mode == 'retired' and self.data['topoId'] in path: status, reply = 404, dict(error='source_raster_not_found')
            elif self.raster_failure == 'busy': status, reply = 503, dict(error='media_busy')
            else:
                body = self.image if self.raster_failure != 'digest' else bytes([self.image[0] ^ 1]) + self.image[1:]
                route.fulfill(body=body, content_type='image/png', headers={'content-length': str(len(body))})
                return
        elif path == '/api/v2/catalog/tree':
            reply = dict(parentId=None, nodes=[], total=0, limit=limit, offset=offset)
        elif path == '/api/v2/catalog/search':
            key = {'member': 'memberSearch', 'private': 'privateSearch', 'retired': 'retiredSearch', 'public': 'privateSearch'}[self.mode]
            reply = copy.deepcopy(self.data[key]); reply.update(limit=limit, offset=offset)
            reply['results'] = reply['results'][offset:offset+limit]
        elif path == '/api/v2/catalog/source-evidence':
            if self.mode == 'public': status, reply = 403, dict(error='members_required')
            else:
                key = {'member': 'memberPage', 'private': 'privatePage', 'retired': 'retiredPage'}[self.mode]
                rows = copy.deepcopy(self.data[key]['items'])
                text, kind = query.get('q', [''])[0].lower(), query.get('entityKind', [None])[0]
                rows = [item for item in rows if text in item['change']['name'].lower() and (not kind or item['change']['entityKind'] == kind)]
                reply = dict(items=rows[offset:offset+limit], total=len(rows), limit=limit, offset=offset)
        elif path == '/api/v2/catalog/review/proposals':
            if self.role == 'member': status, reply = 403, dict(error='catalog_review_denied')
            else:
                rows = [self.detail(proposal)['proposal'] for proposal in self.data['before']]
                reply = dict(proposals=rows[offset:offset+limit], total=len(rows), limit=limit, offset=offset)
        elif re.fullmatch('/api/v2/catalog/review/proposals/[0-9a-f-]+', path):
            if self.role == 'member': status, reply = 403, dict(error='catalog_review_denied')
            else: reply = self.detail(path.rsplit('/', 1)[1])
        elif request.method == 'POST':
            assert request.headers.get('x-topomare-csrf') == 'synthetic-catalog-csrf'
            mutation = dict(path=path, body=request.post_data_json, role=self.role)
            self.mutations.append(mutation)
            proposal = path.split('/')[-2]
            if path.endswith('/source-evidence'):
                assert proposal == self.data['topoProposalId']
                assert request.post_data_json == {}
                self.prepared.add(proposal); reply = self.data['prepareResponse']
            elif path.endswith('/publish'):
                assert request.post_data_json == dict(reason='Curator checked current human source evidence',
                    decisions=[dict(localRef=self.data['before'][proposal]['envelope']['changes'][0]['localRef'], action='CREATE')])
                if self.role != 'curator': status, reply = 403, dict(error='catalog_publish_denied')
                else:
                    self.published.add(proposal); reply = self.data['publicationResponses'][proposal]
            else:
                self.unexpected.append(path); status, reply = 404, dict(error='unexpected fixture mutation')
        else:
            self.unexpected.append(path); status, reply = 404, dict(error='unexpected fixture request')
        route.fulfill(status=status, content_type='application/json', body=json.dumps(reply), headers={'cache-control': 'no-store'})


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--fixtures', required=True)
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    root, output = Path(__file__).resolve().parents[2], Path(args.output)
    output.mkdir(parents=True, exist_ok=True)
    fixture = Fixture(root, Path(args.fixtures))
    results, errors = [], []
    started = time.monotonic()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, args=['--disable-dev-shm-usage', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu', '--num-raster-threads=1', '--renderer-process-limit=2'])
        context = browser.new_context(viewport=dict(width=1500, height=1100), device_scale_factor=1, service_workers='block')
        context.add_cookies([dict(name='__Host-topomare-csrf', value='synthetic-catalog-csrf', url='https://catalog.test/', secure=True, sameSite='Strict')])
        context.route('**/*', fixture.route)
        page = context.new_page()
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.set_default_timeout(15000)
        def sources(text=''):
            page.goto('https://catalog.test/')
            page.get_by_text('Source evidence', exact=True).click()
            if text: page.get_by_role('searchbox', name='Find source evidence').fill(text)
        try:
            # Source raster: real API checkpoint bytes, production CSP and feature controls.
            sources('Source topo')
            topo_name = next(item['change']['name'] for item in fixture.data['memberPage']['items'] if item['change']['entityKind'] == 'TOPO')
            topo = page.get_by_role('img', name=topo_name, exact=True)
            expect(topo).to_be_visible()
            expect(topo.locator('image')).to_have_attribute('href', re.compile('^blob:'))
            page.get_by_role('button', name='Highlight', exact=True).click()
            expect(topo.locator('g[stroke-width="5"]')).to_have_count(1)
            page.get_by_role('switch').uncheck()
            expect(topo.locator('polyline')).to_have_count(0)
            page.get_by_role('switch').check()
            page.screenshot(path=str(output / 'source-topo.png'), full_page=True)
            results.append('member source raster, production CSP, highlight and overlay toggle')

            page.get_by_role('searchbox', name='Find source evidence').fill('Image-only map')
            expect(page.get_by_text('Image-only source map', exact=True)).to_be_visible()
            expect(page.locator('g[stroke-dasharray="8 5"]')).to_have_count(1)
            expect(page.locator('g[stroke-dasharray="1 6"][stroke-linecap="round"]')).to_have_count(1)
            expect(page.get_by_text(re.compile('Source connections: Depicted trail → Dotted continuation'))).to_be_visible()
            page.screenshot(path=str(output / 'source-map.png'), full_page=True)
            page.get_by_role('searchbox', name='Find source evidence').fill('Surveyed map')
            expect(page.get_by_text('Independently verified geographic alignment', exact=True)).to_be_visible()
            expect(page.get_by_text(re.compile('uncertainty 2.01 m'))).to_be_visible()
            page.get_by_role('searchbox', name='Find source evidence').fill('Parking')
            expect(page.get_by_text('parking · geographic uncertainty 3 m', exact=True)).to_be_visible()
            expect(page.get_by_role('link', name='Open this location on OpenStreetMap')).to_have_attribute('href', re.compile('mlat=38.8&mlon=-9.2'))
            page.get_by_role('searchbox', name='Find source evidence').fill('Surveyed approach')
            expect(page.get_by_role('img', name=re.compile('geographic outline'))).to_be_visible()
            results.append('image-only and surveyed maps, distinct line styles, connections, verified point and path geography')

            page.get_by_role('searchbox', name='Find source evidence').fill('Walking time')
            expect(page.get_by_text(re.compile('20 minutos desde o estacionamento'))).to_be_visible()
            expect(page.get_by_text('Starting point', exact=True)).to_be_visible()
            page.get_by_role('searchbox', name='Find source evidence').fill('Equipment rating')
            expect(page.get_by_text('Subjective source rating', exact=True)).to_be_visible()
            expect(page.get_by_role('heading', name='Equipment: 3 / 5')).to_be_visible()
            page.get_by_role('searchbox', name='Find source evidence').fill('Grade chart')
            expect(page.get_by_text('Estimated ±1 routes', exact=True)).to_be_visible()
            expect(page.get_by_text('Source total: 7 routes', exact=True)).to_be_visible()
            page.screenshot(path=str(output / 'source-place-context.png'), full_page=True)
            results.append('walking origin, subjective rating scale, explicit/estimated chart values and source totals')

            # A busy copy service and a byte digest mismatch both recover only on explicit retry.
            for failure, message in [('busy', 'The verified media service is busy. Retry this image.'), ('digest', 'Source image differs from its reviewed byte digest.')]:
                fixture.raster_failure = failure
                sources('Source topo')
                expect(page.get_by_text(message, exact=True)).to_be_visible()
                fixture.raster_failure = None
                page.get_by_role('button', name='Retry image', exact=True).click()
                expect(page.get_by_role('img', name=topo_name, exact=True)).to_be_visible()
            results.append('busy media and mismatched bytes fail visibly and recover on explicit retry')

            # Responses were captured from the real SQL visibility/retirement queries.
            fixture.mode = 'private'; sources()
            expect(page.get_by_text('No reviewed source evidence has been published here.', exact=True)).to_be_visible()
            assert not page.locator('svg image').count()
            fixture.mode = 'retired'; sources('Source topo')
            expect(page.get_by_text('No reviewed source evidence has been published here.', exact=True)).to_be_visible()
            fixture.mode = 'public'; sources()
            expect(page.get_by_text('members_required', exact=True)).to_be_visible()
            assert not page.locator('svg image').count()
            fixture.mode, fixture.role = 'member', 'member'
            page.goto('https://catalog.test/review/proposals')
            expect(page.get_by_text('catalog_review_denied', exact=True)).to_be_visible()
            assert not page.get_by_role('button', name='Publish to Catalog', exact=True).count()
            results.append('private-parent and retired-target source removal; nonmember/member review denials')

            fixture.role = 'reviewer'
            proposal = fixture.data['topoProposalId']
            page.goto('https://catalog.test/review/proposals/' + proposal)
            expect(page.get_by_text('Prepare source evidence to load the verified image.', exact=True)).to_be_visible()
            page.get_by_role('textbox', name='Curator decision reason').fill('Curator checked current human source evidence')
            expect(page.get_by_role('button', name='Publish to Catalog', exact=True)).to_be_disabled()
            page.get_by_role('button', name='Verify source evidence and prepare image', exact=True).click()
            expect(page.get_by_role('img', name=topo_name, exact=True)).to_be_visible()
            expect(page.get_by_role('button', name='Publish to Catalog', exact=True)).to_be_enabled()
            page.get_by_role('button', name='Publish to Catalog', exact=True).click()
            page.get_by_role('button', name='Publish', exact=True).click()
            expect(page.get_by_text('catalog_publish_denied', exact=True)).to_be_visible()
            assert proposal not in fixture.published
            fixture.role = 'curator'
            page.get_by_role('button', name='Publish to Catalog', exact=True).click()
            page.get_by_role('button', name='Publish', exact=True).click()
            expect(page.get_by_text('Catalog publication result', exact=True)).to_be_visible()
            assert proposal in fixture.published
            page.screenshot(path=str(output / 'curator-source-publication.png'), full_page=True)
            results.append('reviewer image checkpoint, curator-only publication and immutable published result')

            for kind in ['ACCESS_MAP', 'ACCESS_FEATURE', 'PLACE_CONTEXT']:
                proposal = next(key for key, detail in fixture.data['before'].items() if detail['envelope']['changes'][0]['entityKind'] == kind)
                page.goto('https://catalog.test/review/proposals/' + proposal)
                expect(page.get_by_text('Reviewed Rockingest source evidence', exact=True)).to_be_visible()
                expect(page.get_by_text('Curator decision', exact=True)).to_be_visible()
            page.goto('https://catalog.test/review/proposals')
            expect(page.get_by_text(re.compile(r'1 changes \(1 source maps\)')).first).to_be_visible()
            expect(page.get_by_text(re.compile(r'1 changes \(1 geographic features\)')).first).to_be_visible()
            expect(page.get_by_text(re.compile(r'1 changes \(1 place observations\)')).first).to_be_visible()
            results.append('all four source-family review details and accurate queue counts')
            assert not fixture.unexpected, fixture.unexpected
            assert not errors, errors
        except Exception:
            page.screenshot(path=str(output / 'failure.png'), full_page=True)
            (output / 'failure.html').write_text(page.content())
            raise
        finally:
            report = dict(schemaVersion='rockdb.source-browser-qualification.v1', synthetic=True,
                fixtureSha256=hashlib.sha256(fixture.source.read_bytes()).hexdigest(), results=results, pageErrors=errors,
                unexpectedRequests=fixture.unexpected, mutations=fixture.mutations,
                seconds=round(time.monotonic()-started, 2), chromium=browser.version)
            (output / 'report.json').write_text(json.dumps(report, indent=2) + '\n')
            browser.close()
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
