# RockDB image definitions

These Dockerfiles are release inputs, not production Compose build targets.
Every `FROM` is supplied through a build argument so CI must provide exact
base references ending in `@sha256:<digest>`. A release is rejected if its
final database, API, media, web, or operator image is not also recorded by immutable
digest. `base-images.env.example` documents the four required arguments with
deliberately unusable placeholder references; it is not release input.

- `Dockerfile.database` packages the PostGIS database initialization and
  refuses foreign or partially initialized RockDB volumes.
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
