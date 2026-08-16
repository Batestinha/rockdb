# ADR 0001: Credential and authorization ownership

Status: accepted for implementation

## Decision

Keycloak 26.7 is the OIDC credential provider. Topomare IAM creates its own
opaque UUID for every person and links the Keycloak subject through an explicit
provider record. Topomare IAM, not Keycloak realm roles, owns application and
resource authorization.

Applications validate audience-bound OIDC credentials and resolve effective
grants using the Topomare subject. Service-to-service operations use dedicated
OIDC clients and never impersonate a person implicitly.

## Consequences

- Replacing the credential provider does not change catalog authorship IDs.
- Piwigo, WABP, Mergin, and Drawpile identifiers are projections, not identity.
- Landing-page visibility is presentation; every destination enforces access.
- The canonical operator-console origin is
  `https://wabpconsole.topomare.de`. It and the alternate Tailscale origin use
  the same principal and `operator_console.full` grant.
