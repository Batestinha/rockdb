# Piwigo MariaDB reader integration

This disposable fixture verifies the one-shot Piwigo source reader against a
real mixed-engine MariaDB schema. It never contacts or mounts a live Piwigo
installation.

The exercise holds `FLUSH TABLES WITH READ LOCK` on the reader's single
physical session, starts independent writes against a MyISAM table and an
InnoDB table, and checks both server threads are waiting before reads proceed.
It then proves the exported rows contain the all-before epoch and that both
writes complete only after the reader unlocks. A second read exercises the
production connection factory. A separate `SELECT`-only account proves that
failure to acquire the global lock is terminal and does not fall back to an
inconsistent read path.

Run it from the repository root:

```sh
./ops/piwigo-mariadb-reader-test/run.sh
```

The runner defaults to the locally available MariaDB 11.8.6 image pinned by
digest. `TOPOMARE_PIWIGO_MARIADB_TEST_IMAGE` may override it only with another
immutable digest reference already present in the local image store. Database
state lives on tmpfs, credentials are local-test-only, and the container is
removed on exit. The runner copies the SQL fixture to a dedicated temporary
directory before applying the container-only SELinux label, leaving the source
tree's labels untouched.
