# Source evidence restore qualification

Run this fixture only in a disposable Docker test engine with the repository's
dependencies already installed and contracts/pixel decoder built. Application
code runs in bounded containers. PostgreSQL uses a private internal network,
no published ports and temporary memory storage. The source container is removed
after backup; restore starts a separately initialized PostgreSQL cluster.

```sh
ROCKDB_TEST_DATABASE_IMAGE=registry.example/rockdb-database@sha256:EXACT_REBUILT_DIGEST \
ROCKDB_RESTORE_TEST_ARTIFACT_ROOT=/absolute/path/to/new/empty/artifact-directory \
ROCKDB_TEST_LOCK_FILE=/absolute/path/to/shared-test-lane.lock \
bash scripts/tests/source-evidence-restore-container-test.sh
```

`DOCKER_HOST` selects the disposable engine. `ROCKDB_TEST_DATABASE_IMAGE` must
select the rebuilt owner image by digest or immutable local image ID. Its
packaged initialization, entrypoint and backup command run as 999:999; the
fixture never substitutes an unbuilt upstream base or host script. The fixture
records the actual engine versions and every migration checksum.

The test applies migrations through 007, runs the owner SQL invariants and keeps
representative places, problems, routes, pitches, audit events, immutable source
observations and two historical problem versions. It then runs the exact owner
migration runner, compares all existing data hashes and function privileges,
checks empty-database migration and replay, and runs the actual API integration
tests for all source families and the existing Rockdev/Drawpile publication path.

Backup and restore execute `ops/database/backup-restore.sh` unchanged. The test
compares every application table and view by count and ordered content hash,
sequence positions, function definitions/privileges and constraint definitions.
It recomputes retained proposal, version, receipt, provider and copy digests and
checks restored runtime role boundaries. Duplicate backup epochs and nonempty
restore targets must reject. Reports and the archive remain in the supplied
artifact directory; the containers and internal network are removed.

All source content, curators and external provider responses are synthetic. This
qualifies SQL migration/restore behavior and application transactions; it does
not certify extraction accuracy or perform a production backup.
