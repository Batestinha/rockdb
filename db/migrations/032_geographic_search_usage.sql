CREATE TABLE catalog.geographic_search_usage (
  provider text NOT NULL,
  day date NOT NULL,
  requests integer NOT NULL CHECK (requests > 0),
  PRIMARY KEY (provider,day)
);
GRANT SELECT, INSERT, UPDATE ON catalog.geographic_search_usage TO rockdb_api_write;
