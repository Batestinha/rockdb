export function configuredMerginProjectUrl(value: unknown): string | undefined {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string") {
    throw new Error("The Mergin project URL must be a string.");
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("The Mergin project URL must be an absolute HTTPS URL.");
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new Error("The Mergin project URL must use HTTPS without credentials, query, or fragment.");
  }
  return url.href;
}
