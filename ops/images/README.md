# RockDB image definitions

These Dockerfiles are release inputs, not production Compose build targets.
Every `FROM` is supplied through a build argument so CI must provide exact
base references ending in `@sha256:<digest>`. A release is rejected if its
final database, API, media, web, or operator image is not also recorded by immutable
digest. `base-images.env.example` documents the four required arguments with
deliberately unusable placeholder references; it is not release input.

- `Dockerfile.database` packages the PostGIS database initialization and
  refuses foreign or partially initialized RockDB volumes. It runs only as
  UID/GID 999 and installs PostGIS 3.6.4 from signed PGDG packages on the
  official PostgreSQL 16.15 Debian Trixie base. Build-time package updates apply
  available Debian security fixes; every resulting image still needs its
  digest, package inventory and vulnerability scan recorded.
- `Dockerfile.api` contains only the compiled catalog API and its runtime
  dependencies.
- `Dockerfile.media` contains only the compiled catalog-media gateway and its
  decoder dependency.
- `Dockerfile.web` builds the catalog UI and serves immutable static assets as
  an unprivileged nginx process.
- `Dockerfile.operator` contains migrations and the catalog-media
  reconciliation CLI. Migration/operator code does not enter steady-state
  runtime images.

The API and operator entrypoint reads database URLs from private mounted files
and exports them only inside the container process. It never prints secret
values. Provider and media tokens remain file-backed all the way into their
application configuration.

The API, media and operator runtime stages apply supported Debian package
updates and record `/usr/local/share/rockdb-runtime-packages.tsv`. They remove
bundled npm, npx, Corepack and Yarn, and copy production dependencies from the
build stages. Runtime commands invoke Node directly; dependency installation
remains in the build stages. Record a vulnerability scan of each resulting
image, including the copied application dependencies.
The web runtime also applies supported Debian updates, retains the upstream
unprivileged nginx configuration, and returns to UID/GID 101 before execution.
The qualified Linux/amd64 Node base is
`docker.io/library/node@sha256:4d676821dff059fd00d277ee4261ef34ea712317fed0737c03941481b5760c96`
(Node 22.23.2, image ID `sha256:6e6261159fd399ebe5a3d556b7d89da9c85c873f3f270918aad6c8107da8b411`).
The nginx base is
`docker.io/nginxinc/nginx-unprivileged@sha256:50e09916175f079efd97128483fc1827ce05a84a50e30062d9f7d1de6cf60252`
(nginx 1.30.4, image ID `sha256:f4c0fe3e4e87813f711f31a29690c4e682f81843d983757cb9bb710b031dc333`).
Runtime builds check these executable versions in addition to image references.
Use `scripts/tests/runtime-image-smoke.sh ROLE IMMUTABLE_IMAGE` with
`ROCKDB_TEST_LOCK_FILE` set to the shared disposable-test lock to verify the
rebuilt API, media, operator and web runtimes without external accounts or data.

The retained `ROCKDB_POSTGIS_IMAGE` build key must now point to the official
PostgreSQL base, not an already built PostGIS image. The qualified Linux/amd64
base is `docker.io/library/postgres@sha256:f1c3376c26f2609ab9f29f71f824103fe2fcd8ee0346485cb6122a4f93df6f94`
(image ID `sha256:80f4c7a5e91618546dce5b4fe60cf03b14c0f9efa7e40157278d122772ced8d2`).
The Dockerfile checks PostgreSQL and account identity and records installed
packages in `/usr/local/share/rockdb-database-packages.tsv`. It removes the
upstream root-only `gosu` helper; database entrypoint execution as root fails.

Provision fresh data directories as 999:999 with mode 0700 before launching
this image. Container test initializers do that only for their new disposable
volumes. The separate development Compose path uses its own upstream image
and role fixture; it does not launch the production database image.

Moving from the retained Debian 11/PostGIS 3.5 database to this Debian 13 image
requires a fresh logical restore. Keep the old physical volume for rollback;
do not attach it to the new image. Restore rebuilds indexes against the new
glibc/PostGIS versions. The packaged bootstrap and backup commands otherwise
retain their existing role, marker, archive and permission contracts.
