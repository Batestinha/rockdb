import type { RockdevBoulderRecord } from "@topomare/contracts";

export type RockdevHierarchyFilter = "ALL" | "BOULDER" | "PHOTO" | "LINE";
export type RockdevHierarchySort = "NAME" | "NEWEST" | "CONTENT";
export type RockdevHierarchyDirection = "ASC" | "DESC";

function includes(value: string | undefined, query: string): boolean {
  return value?.toLocaleLowerCase().includes(query) ?? false;
}

export function arrangeBoulders(
  boulders: RockdevBoulderRecord[],
  input: {
    query: string;
    filter: RockdevHierarchyFilter;
    sort: RockdevHierarchySort;
    direction: RockdevHierarchyDirection;
  },
): RockdevBoulderRecord[] {
  const query = input.query.trim().toLocaleLowerCase();
  const matches = (boulder: RockdevBoulderRecord): boolean => {
    if (query === "") {
      if (input.filter === "PHOTO") return boulder.photos.length > 0;
      if (input.filter === "LINE") {
        return boulder.photos.some((photo) => (photo.drawing?.lines.length ?? 0) > 0);
      }
      return true;
    }
    const boulderMatch = [boulder.name, boulder.notes].some((value) => includes(value, query));
    const photoMatch = boulder.photos.some((photo) =>
      [photo.blobSha256, photo.canonicalPixelSha256, photo.mimeType].some((value) =>
        includes(value, query),
      ),
    );
    const lineMatch = boulder.photos.some((photo) =>
      photo.drawing?.lines.some((line) =>
        [
          line.stableCode,
          line.label,
          line.problemName,
          line.gradeSystem,
          line.gradeValue,
          line.description,
        ].some((value) => includes(value, query)),
      ) ?? false,
    );
    if (input.filter === "BOULDER") return boulderMatch;
    if (input.filter === "PHOTO") return photoMatch;
    if (input.filter === "LINE") return lineMatch;
    return boulderMatch || photoMatch || lineMatch;
  };
  const direction = input.direction === "ASC" ? 1 : -1;
  return [...boulders]
    .filter(matches)
    .sort((left, right) => {
      let comparison: number;
      if (input.sort === "NEWEST") {
        comparison =
          Math.max(0, ...left.photos.map((photo) => Date.parse(photo.capturedAt))) -
          Math.max(0, ...right.photos.map((photo) => Date.parse(photo.capturedAt)));
      } else if (input.sort === "CONTENT") {
        const count = (boulder: RockdevBoulderRecord) =>
          boulder.photos.length +
          boulder.photos.reduce(
            (total, photo) => total + (photo.drawing?.lines.length ?? 0),
            0,
          );
        comparison = count(left) - count(right);
      } else {
        comparison = left.name.localeCompare(right.name, undefined, { sensitivity: "base" });
      }
      if (comparison !== 0) return comparison * direction;
      return left.id.localeCompare(right.id);
    });
}
