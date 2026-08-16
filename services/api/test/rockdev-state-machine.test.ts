import { RockdevSiteStateSchema } from "@topomare/contracts";
import { describe, expect, it } from "vitest";
import {
  evaluateSiteChange,
  SiteChangeValidationError,
  type RockdevSiteState,
} from "../src/rockdev/state-machine.js";

const states = RockdevSiteStateSchema.options;

function potentialFor(state: RockdevSiteState): number | undefined {
  return state === "SCOUTED" ? 2 : undefined;
}

describe("Rockdev site state machine", () => {
  it("accepts all 20 distinct state transitions when a reason is supplied", () => {
    const transitions = states.flatMap((previousState) =>
      states
        .filter((nextState) => nextState !== previousState)
        .map((nextState) => ({ previousState, nextState })),
    );
    expect(transitions).toHaveLength(20);
    for (const transition of transitions) {
      expect(
        evaluateSiteChange({
          ...transition,
          potential: potentialFor(transition.nextState),
          transitionReason: "field correction or lifecycle change",
        }),
      ).toMatchObject({
        kind: "STATE_TRANSITION",
        appendStateEvent: true,
        appendScoutingVisit: transition.nextState === "SCOUTED",
      });
    }
  });

  it("rejects every distinct transition without a reason", () => {
    for (const previousState of states) {
      for (const nextState of states) {
        if (previousState === nextState) continue;
        expect(() =>
          evaluateSiteChange({
            previousState,
            nextState,
            potential: potentialFor(nextState),
          }),
        ).toThrowError(SiteChangeValidationError);
      }
    }
  });

  it("keeps scouting observations separate from metadata updates and no-ops", () => {
    expect(
      evaluateSiteChange({
        previousState: "SCOUTED",
        nextState: "SCOUTED",
        potential: 3,
        scoutingObservationChanged: true,
      }),
    ).toEqual({
      kind: "SCOUTING_OBSERVATION",
      appendStateEvent: true,
      appendScoutingVisit: true,
    });
    expect(
      evaluateSiteChange({
        previousState: "DEVELOPMENT_STARTED",
        nextState: "DEVELOPMENT_STARTED",
        metadataChanged: true,
      }),
    ).toMatchObject({ kind: "METADATA_UPDATE", appendStateEvent: false });
    expect(
      evaluateSiteChange({
        previousState: "BUSTED",
        nextState: "BUSTED",
      }),
    ).toMatchObject({ kind: "NOOP", appendStateEvent: false });
  });

  it("enforces potential only on SCOUTED observations", () => {
    expect(() => evaluateSiteChange({ nextState: "SCOUTED" })).toThrowError(
      expect.objectContaining({ code: "scouted_potential_required" }),
    );
    expect(() => evaluateSiteChange({ nextState: "BUSTED", potential: 1 })).toThrowError(
      expect.objectContaining({ code: "potential_not_applicable" }),
    );
  });
});
