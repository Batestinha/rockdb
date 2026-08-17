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

export interface RockdevMapTileConfig {
  urlTemplate: string;
  attribution: string;
}

export function configuredDrawpileClientUrl(value: unknown): string | undefined {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string") {
    throw new Error("The Drawpile client URL must be a string.");
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("The Drawpile client URL must be an absolute HTTPS URL.");
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new Error(
      "The Drawpile client URL must be an HTTPS origin without credentials, path, query, or fragment.",
    );
  }
  return url.origin;
}

export function drawpileSessionUrl(clientOrigin: string, sessionUlid: string): string {
  if (!/^[0-7][0-9a-hjkmnp-tv-z]{25}$/u.test(sessionUlid)) {
    throw new Error("Drawpile session identifier is invalid.");
  }
  const validatedOrigin = configuredDrawpileClientUrl(clientOrigin);
  if (!validatedOrigin) throw new Error("Drawpile client origin is required.");
  const url = new URL("/", validatedOrigin);
  url.searchParams.set("session", sessionUlid);
  return url.href;
}

export function configuredCatalogReviewUrl(
  templateValue: unknown,
  proposalId: string,
): string | undefined {
  if (templateValue === undefined || templateValue === "") return undefined;
  if (typeof templateValue !== "string") {
    throw new Error("The Catalog review URL template must be a string.");
  }
  if (templateValue.split("{proposalId}").length !== 2) {
    throw new Error("The Catalog review URL template must contain {proposalId} exactly once.");
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(proposalId)) {
    throw new Error("The Catalog proposal identifier is invalid.");
  }
  let url: URL;
  try {
    url = new URL(templateValue.replace("{proposalId}", proposalId));
  } catch {
    throw new Error("The Catalog review URL template must be an absolute HTTPS URL.");
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new Error(
      "The Catalog review URL template must use HTTPS without credentials, query, or fragment.",
    );
  }
  return url.href;
}

export function configuredRockdevMapTiles(
  urlTemplateValue: unknown,
  attributionValue: unknown,
): RockdevMapTileConfig | undefined {
  const urlMissing = urlTemplateValue === undefined || urlTemplateValue === "";
  const attributionMissing = attributionValue === undefined || attributionValue === "";
  if (urlMissing && attributionMissing) {
    return undefined;
  }
  if (urlMissing !== attributionMissing) {
    throw new Error("The map tile URL template and attribution must be configured together.");
  }
  if (typeof urlTemplateValue !== "string" || typeof attributionValue !== "string") {
    throw new Error("The map tile URL template and attribution must be strings.");
  }
  if (attributionValue.trim() === "") {
    throw new Error("The map tile URL template and attribution must be configured together.");
  }
  for (const placeholder of ["{z}", "{x}", "{y}"]) {
    if (urlTemplateValue.split(placeholder).length !== 2) {
      throw new Error(`The map tile URL must contain ${placeholder} exactly once.`);
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(
      urlTemplateValue.replace("{z}", "0").replace("{x}", "0").replace("{y}", "0"),
    );
  } catch {
    throw new Error("The map tile URL template must be an absolute HTTPS URL.");
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new Error(
      "The map tile URL template must use HTTPS without credentials, query, or fragment.",
    );
  }
  const attribution = attributionValue.trim();
  if (attribution.length > 240 || /[\u0000-\u001f\u007f]/u.test(attribution)) {
    throw new Error("The map tile attribution must be plain text up to 240 characters.");
  }
  return { urlTemplate: urlTemplateValue, attribution };
}
