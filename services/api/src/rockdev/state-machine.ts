import { RockdevSiteStateSchema } from "@topomare/contracts";
import type { z } from "zod";

export type RockdevSiteState = z.infer<typeof RockdevSiteStateSchema>;

export type SiteChangeKind =
  | "INITIAL"
  | "STATE_TRANSITION"
  | "SCOUTING_OBSERVATION"
  | "METADATA_UPDATE"
  | "NOOP";

export interface SiteChangeEvaluation {
  kind: SiteChangeKind;
  appendStateEvent: boolean;
  appendScoutingVisit: boolean;
}

export class SiteChangeValidationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export function evaluateSiteChange(input: {
  previousState?: RockdevSiteState;
  nextState: RockdevSiteState;
  potential?: number;
  transitionReason?: string;
  metadataChanged?: boolean;
  scoutingObservationChanged?: boolean;
}): SiteChangeEvaluation {
  const parsedState = RockdevSiteStateSchema.safeParse(input.nextState);
  if (!parsedState.success) {
    throw new SiteChangeValidationError("invalid_state", "site state is not recognized");
  }
  if (
    input.nextState === "SCOUTED" &&
    (!Number.isInteger(input.potential) || input.potential === undefined || input.potential < 1 || input.potential > 3)
  ) {
    throw new SiteChangeValidationError(
      "scouted_potential_required",
      "SCOUTED observations require potential from 1 to 3",
    );
  }
  if (input.nextState !== "SCOUTED" && input.potential !== undefined) {
    throw new SiteChangeValidationError(
      "potential_not_applicable",
      "potential applies only to SCOUTED observations",
    );
  }
  if (input.nextState !== "SCOUTED" && input.scoutingObservationChanged) {
    throw new SiteChangeValidationError(
      "scouting_observation_not_applicable",
      "scouting observations apply only to SCOUTED sites",
    );
  }

  if (input.previousState === undefined) {
    return {
      kind: "INITIAL",
      appendStateEvent: true,
      appendScoutingVisit: input.nextState === "SCOUTED",
    };
  }

  if (input.previousState !== input.nextState) {
    if (!input.transitionReason?.trim()) {
      throw new SiteChangeValidationError(
        "transition_reason_required",
        "every state transition requires a non-empty reason",
      );
    }
    return {
      kind: "STATE_TRANSITION",
      appendStateEvent: true,
      appendScoutingVisit: input.nextState === "SCOUTED",
    };
  }

  if (input.nextState === "SCOUTED" && input.scoutingObservationChanged) {
    return {
      kind: "SCOUTING_OBSERVATION",
      appendStateEvent: true,
      appendScoutingVisit: true,
    };
  }
  if (input.metadataChanged) {
    return {
      kind: "METADATA_UPDATE",
      appendStateEvent: false,
      appendScoutingVisit: false,
    };
  }
  return { kind: "NOOP", appendStateEvent: false, appendScoutingVisit: false };
}
