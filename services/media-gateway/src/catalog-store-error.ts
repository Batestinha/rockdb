export type CatalogStoreErrorCode =
  | "not_found"
  | "conflict"
  | "corrupt"
  | "unsafe_path"
  | "permission_denied";

export class CatalogStoreError extends Error {
  constructor(readonly code: CatalogStoreErrorCode) {
    super(code);
  }
}
