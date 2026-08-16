INSERT INTO iam.applications (key, label, auto_redirect_eligible, sort_order)
VALUES
  ('gallery', 'Gallery', true, 10),
  ('rockdev', 'Rock development', true, 20),
  ('catalog', 'Climbing catalog', true, 30),
  ('operator-console', 'Operator console', true, 90),
  ('climbing-ingest', 'Climbing ingestion', true, 100)
ON CONFLICT (key) DO NOTHING;

INSERT INTO iam.permissions (key, description)
VALUES
  ('app.launch', 'Launch and enter an application'),
  ('gallery.view', 'View permitted gallery content'),
  ('gallery.upload', 'Upload gallery media in permitted scopes'),
  ('gallery.admin', 'Administer gallery users, media, and permissions'),
  ('rockdev.view', 'View permitted Rockdev records'),
  ('rockdev.location.create', 'Create development locations'),
  ('rockdev.location.transition', 'Change development location state'),
  ('rockdev.photo.add', 'Submit Rockdev photos'),
  ('rockdev.photo.delete-own-unfrozen', 'Delete an owned photo before topo work begins'),
  ('rockdev.topo.draw', 'Open and contribute to Rockdev topo drawings'),
  ('rockdev.curate', 'Curate Rockdev records and catalog submissions'),
  ('rockdev.admin', 'Administer Rockdev and override object policy'),
  ('catalog.view', 'View permitted canonical catalog records'),
  ('catalog.propose', 'Submit catalog publication proposals'),
  ('catalog.review', 'Review, merge, and request changes to proposals'),
  ('catalog.publish', 'Publish canonical catalog versions'),
  ('catalog.admin', 'Administer catalog policy and visibility'),
  ('operator_console.full', 'Use the complete operator console'),
  ('climbing_ingest.review', 'Review extraction candidates'),
  ('climbing_ingest.submit', 'Submit reviewed candidates to catalog')
ON CONFLICT (key) DO NOTHING;

INSERT INTO iam.roles (application_key, key, label, description)
VALUES
  ('gallery', 'viewer', 'Gallery viewer', 'Launch and view permitted gallery content'),
  ('gallery', 'contributor', 'Gallery contributor', 'View and upload permitted gallery content'),
  ('gallery', 'admin', 'Gallery administrator', 'Full gallery administration'),
  ('rockdev', 'viewer', 'Rockdev viewer', 'Launch and view permitted development records'),
  ('rockdev', 'contributor', 'Rockdev contributor', 'Create locations, transition states, add photos, and draw topoes'),
  ('rockdev', 'curator', 'Rockdev curator', 'Curate records and submit them for publication'),
  ('rockdev', 'admin', 'Rockdev administrator', 'Full Rockdev administration and policy overrides'),
  ('catalog', 'viewer', 'Catalog viewer', 'Launch and view permitted catalog records'),
  ('catalog', 'contributor', 'Catalog contributor', 'Submit catalog proposals'),
  ('catalog', 'curator', 'Catalog curator', 'Review and publish catalog proposals'),
  ('catalog', 'admin', 'Catalog administrator', 'Full catalog administration'),
  ('operator-console', 'platform-operator', 'Platform operator', 'Complete operator-console access'),
  ('climbing-ingest', 'reviewer', 'Ingestion reviewer', 'Review extraction candidates'),
  ('climbing-ingest', 'publisher', 'Ingestion publisher', 'Review and submit candidates to catalog')
ON CONFLICT (application_key, key) DO NOTHING;

WITH bindings(application_key, role_key, permission_key) AS (
  VALUES
    ('gallery', 'viewer', 'app.launch'),
    ('gallery', 'viewer', 'gallery.view'),
    ('gallery', 'contributor', 'app.launch'),
    ('gallery', 'contributor', 'gallery.view'),
    ('gallery', 'contributor', 'gallery.upload'),
    ('gallery', 'admin', 'app.launch'),
    ('gallery', 'admin', 'gallery.view'),
    ('gallery', 'admin', 'gallery.upload'),
    ('gallery', 'admin', 'gallery.admin'),
    ('rockdev', 'viewer', 'app.launch'),
    ('rockdev', 'viewer', 'rockdev.view'),
    ('rockdev', 'contributor', 'app.launch'),
    ('rockdev', 'contributor', 'rockdev.view'),
    ('rockdev', 'contributor', 'rockdev.location.create'),
    ('rockdev', 'contributor', 'rockdev.location.transition'),
    ('rockdev', 'contributor', 'rockdev.photo.add'),
    ('rockdev', 'contributor', 'rockdev.photo.delete-own-unfrozen'),
    ('rockdev', 'contributor', 'rockdev.topo.draw'),
    ('rockdev', 'curator', 'app.launch'),
    ('rockdev', 'curator', 'rockdev.view'),
    ('rockdev', 'curator', 'rockdev.location.create'),
    ('rockdev', 'curator', 'rockdev.location.transition'),
    ('rockdev', 'curator', 'rockdev.photo.add'),
    ('rockdev', 'curator', 'rockdev.photo.delete-own-unfrozen'),
    ('rockdev', 'curator', 'rockdev.topo.draw'),
    ('rockdev', 'curator', 'rockdev.curate'),
    ('rockdev', 'admin', 'app.launch'),
    ('rockdev', 'admin', 'rockdev.view'),
    ('rockdev', 'admin', 'rockdev.location.create'),
    ('rockdev', 'admin', 'rockdev.location.transition'),
    ('rockdev', 'admin', 'rockdev.photo.add'),
    ('rockdev', 'admin', 'rockdev.photo.delete-own-unfrozen'),
    ('rockdev', 'admin', 'rockdev.topo.draw'),
    ('rockdev', 'admin', 'rockdev.curate'),
    ('rockdev', 'admin', 'rockdev.admin'),
    ('catalog', 'viewer', 'app.launch'),
    ('catalog', 'viewer', 'catalog.view'),
    ('catalog', 'contributor', 'app.launch'),
    ('catalog', 'contributor', 'catalog.view'),
    ('catalog', 'contributor', 'catalog.propose'),
    ('catalog', 'curator', 'app.launch'),
    ('catalog', 'curator', 'catalog.view'),
    ('catalog', 'curator', 'catalog.propose'),
    ('catalog', 'curator', 'catalog.review'),
    ('catalog', 'curator', 'catalog.publish'),
    ('catalog', 'admin', 'app.launch'),
    ('catalog', 'admin', 'catalog.view'),
    ('catalog', 'admin', 'catalog.propose'),
    ('catalog', 'admin', 'catalog.review'),
    ('catalog', 'admin', 'catalog.publish'),
    ('catalog', 'admin', 'catalog.admin'),
    ('operator-console', 'platform-operator', 'app.launch'),
    ('operator-console', 'platform-operator', 'operator_console.full'),
    ('climbing-ingest', 'reviewer', 'app.launch'),
    ('climbing-ingest', 'reviewer', 'climbing_ingest.review'),
    ('climbing-ingest', 'publisher', 'app.launch'),
    ('climbing-ingest', 'publisher', 'climbing_ingest.review'),
    ('climbing-ingest', 'publisher', 'climbing_ingest.submit')
)
INSERT INTO iam.role_permissions (role_id, permission_key)
SELECT roles.id, bindings.permission_key
FROM bindings
JOIN iam.roles AS roles
  ON roles.application_key = bindings.application_key
 AND roles.key = bindings.role_key
ON CONFLICT DO NOTHING;

