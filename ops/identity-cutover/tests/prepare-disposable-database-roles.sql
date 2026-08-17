\set ON_ERROR_STOP on

SELECT format(
  'ALTER ROLE %I PASSWORD %L',
  :'identity_importer_role',
  'local-test-only-identity-importer'
)
\gexec

SELECT format(
  'ALTER ROLE %I PASSWORD %L',
  :'runtime_role',
  'local-test-only-runtime'
)
\gexec
