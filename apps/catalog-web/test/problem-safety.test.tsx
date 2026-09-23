import { expect, test } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Descriptions } from "antd";
import { problemSafetyItems } from "../src/ProblemSafety.js";

test("renders assessed problem safety inside catalog descriptions", () => {
  const html = renderToStaticMarkup(createElement(Descriptions, {},
    ...problemSafetyItems({ fallZone: 2, crashpadCount: 3, sitpadCount: 1 })));
  expect(html).toContain("Fall zone");
  expect(html).toContain("2 - some obstructions and/or somewhat flat");
  expect(html).toContain("Number of crashpads needed");
  expect(html).toContain("Sitpad required?");
  expect(html).toContain("Number of sitpads needed");
});

test("renders unassessed problems and unknown counts distinctly", () => {
  const absent = renderToStaticMarkup(createElement(Descriptions, {}, ...problemSafetyItems(undefined)));
  expect(absent).toContain("Not assessed");
  const unknown = renderToStaticMarkup(createElement(Descriptions, {},
    ...problemSafetyItems({ fallZone: 3, crashpadCount: null, sitpadCount: null })));
  expect(unknown).toContain("3 - flat and unobstructed");
  expect(unknown).toContain("Not recorded");
  const obstructed = renderToStaticMarkup(createElement(Descriptions, {},
    ...problemSafetyItems({ fallZone: 1, crashpadCount: 1, sitpadCount: null })));
  expect(obstructed).toContain("1 - obstructed and/or not flat");
});


test("shows omitted update safety as retained and an unchecked sitpad as No", () => {
  const retained = renderToStaticMarkup(createElement(Descriptions, {}, ...problemSafetyItems(undefined,true)));
  expect(retained).toContain("Existing assessment will be retained");
  expect(retained).not.toContain("Not assessed");
  const noSitpad = renderToStaticMarkup(createElement(Descriptions, {},
    ...problemSafetyItems({fallZone:3,crashpadCount:null,sitpadCount:null})));
  expect(noSitpad).toContain(">No<");
  expect(noSitpad).not.toContain("Number of sitpads needed");
});
