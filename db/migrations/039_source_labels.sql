-- What each Rockingest source is called, so a place can credit the document or website it came from.
CREATE TABLE catalog.source_labels (
  source_id uuid PRIMARY KEY,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 500),
  kind text NOT NULL CHECK (kind IN ('file','web')),
  url text CHECK (url IS NULL OR char_length(url) <= 2000),
  edition text CHECK (edition IS NULL OR char_length(edition) <= 200),
  guide text CHECK (guide IS NULL OR char_length(guide) <= 500),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
GRANT SELECT ON catalog.source_labels TO rockdb_api_read,rockdb_api_write;
GRANT INSERT,UPDATE ON catalog.source_labels TO rockdb_api_write;
