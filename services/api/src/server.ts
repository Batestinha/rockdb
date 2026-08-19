import {
  CatalogPlaceKindSchema,
  CatalogProposalDispositionRequestSchema,
  CatalogProposalEnvelopeV1Schema,
  CatalogRockdevMediaImportRequestV1Schema,
  CatalogProposalReviewSortSchema,
  CatalogProposalSourceSchema,
  CatalogProposalStateSchema,
  CatalogReadEntityKindSchema,
  CatalogSearchSortSchema,
  CatalogSortDirectionSchema,
  CLIMBING_INGEST_APPLICATION_KEY,
  CLIMBING_INGEST_SUBMISSION_AUTHORIZATION_DENIED_ERROR,
  CLIMBING_INGEST_SUBMIT_PERMISSION_KEY,
  ClimbingIngestSubmissionAuthorizationDeniedSchema,
  ClimbingIngestSubmissionAuthorizationV1Schema,
  TOPOMARE_BROWSER_CSRF_HEADER_NAME,
  OperatorConsoleSessionV1Schema,
  PiwigoActiveUsersFilterRequestV1Schema,
  PiwigoServiceOperationAuthorizationRequestV1Schema,
  PiwigoServiceOperationAuthorizationResponseV1Schema,
  PiwigoSubjectAuthorizationRequestV1Schema,
  RockdevBoulderCreateRequestSchema,
  RockdevCatalogProposalRequestSchema,
  RockdevLineCreateRequestSchema,
  RockdevPhotoDeleteRequestSchema,
  RockdevPhotoUploadCompletionRequestSchema,
  RockdevPhotoUploadIntentRequestSchema,
  RockdevSiteCreateRequestSchema,
  RockdevSiteStateSchema,
  RockdevSiteTransitionRequestSchema,
  RockdevPromotionSnapshotRequestSchema,
  RockdevTopoStartRequestSchema,
  UuidSchema,
} from "@topomare/contracts";
import cookie from "@fastify/cookie";
import Fastify from "fastify";
import { z } from "zod";
import type { IdentityVerifier, ServiceIdentityVerifier } from "./auth.js";
import {
  createRequirePrincipal,
  createRequireServiceIdentity,
  isWebSessionPrincipal,
  requireResolvedPrincipal,
} from "./auth.js";
import { AccessService } from "./access-service.js";
import {
  CatalogProposalService,
  ProposalConflictError,
} from "./catalog-proposal-service.js";
import {
  CatalogProposalReviewError,
  CatalogProposalReviewService,
} from "./catalog-proposal-review-service.js";
import {
  CatalogPublicationBodySchema,
  CatalogPublicationError,
  CatalogPublicationService,
} from "./catalog-publication-service.js";
import { CatalogReadService } from "./catalog-read-service.js";
import {
  CatalogMediaImportError,
  CatalogMediaImportService,
  type CatalogMediaObjectImporter,
} from "./catalog-media-import-service.js";
import type { DatabasePool } from "./database.js";
import type { WebApplicationConfig } from "./config.js";
import {
  DrawpileExternalAuthError,
  type DrawpileExternalAuthService,
} from "./drawpile-auth-service.js";
import {
  GalleryIntegrationError,
  GalleryIntegrationService,
} from "./gallery-integration-service.js";
import {
  PiwigoActiveUsersFilterError,
  PiwigoActiveUsersFilterService,
} from "./piwigo-active-users-filter-service.js";
import {
  PiwigoSubjectAuthorizationError,
  PiwigoSubjectAuthorizationService,
} from "./piwigo-subject-authorization-service.js";
import {
  RockdevPhotoPolicyError,
  RockdevPhotoService,
  type RockdevMediaGateway,
} from "./rockdev/photo-service.js";
import {
  RockdevSiteService,
  RockdevSiteWorkflowError,
} from "./rockdev/site-service.js";
import {
  RockdevPromotionError,
  RockdevPromotionService,
} from "./rockdev/promotion-service.js";
import { WebAuthService } from "./web-auth-service.js";

const CatalogSearchQuerySchema = z
  .object({
    q: z.string().trim().max(240).default(""),
    entityKind: CatalogReadEntityKindSchema.optional(),
    placeKind: CatalogPlaceKindSchema.optional(),
    gradeSystem: z.string().trim().min(1).max(50).optional(),
    ancestorId: UuidSchema.optional(),
    sort: CatalogSearchSortSchema.default("RELEVANCE"),
    direction: CatalogSortDirectionSchema.default("DESC"),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict();

const CatalogTreeQuerySchema = z
  .object({
    parentId: UuidSchema.optional(),
    sort: z.enum(["NAME", "KIND", "UPDATED"]).default("NAME"),
    direction: CatalogSortDirectionSchema.default("ASC"),
  })
  .strict();

const CatalogProposalParamsSchema = z.object({ proposalId: UuidSchema }).strict();
const CatalogProposalReviewQuerySchema = z
  .object({
    q: z.string().trim().max(240).default(""),
    sourceSystem: CatalogProposalSourceSchema.optional(),
    state: CatalogProposalStateSchema.optional(),
    entityKind: z.enum(["PLACE", "PROBLEM", "TOPO"]).optional(),
    sort: CatalogProposalReviewSortSchema.default("SUBMITTED"),
    direction: CatalogSortDirectionSchema.default("DESC"),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict();
const RockdevPhotoParamsSchema = z.object({ photoId: UuidSchema }).strict();
const RockdevSiteParamsSchema = z.object({ siteId: UuidSchema }).strict();
const RockdevBoulderParamsSchema = z.object({ boulderId: UuidSchema }).strict();
const RockdevUploadParamsSchema = z.object({ uploadId: UuidSchema }).strict();
const RockdevDrawingParamsSchema = z.object({ drawingDocumentId: UuidSchema }).strict();
const RockdevPromotionSnapshotParamsSchema = z.object({ snapshotId: UuidSchema }).strict();
const RockdevSiteListQuerySchema = z
  .object({
    q: z.string().trim().max(240).default(""),
    state: RockdevSiteStateSchema.optional(),
    west: z.coerce.number().min(-180).max(180).optional(),
    south: z.coerce.number().min(-90).max(90).optional(),
    east: z.coerce.number().min(-180).max(180).optional(),
    north: z.coerce.number().min(-90).max(90).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(100),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict()
  .superRefine((query, context) => {
    const bounds = [query.west, query.south, query.east, query.north];
    const supplied = bounds.filter((value) => value !== undefined).length;
    if (supplied !== 0 && supplied !== 4) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["west"],
        message: "west, south, east, and north must be supplied together",
      });
      return;
    }
    if (
      query.west !== undefined &&
      query.east !== undefined &&
      query.west >= query.east
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["east"],
        message: "east must be greater than west",
      });
    }
    if (
      query.south !== undefined &&
      query.north !== undefined &&
      query.south >= query.north
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["north"],
        message: "north must be greater than south",
      });
    }
  });

export function createServer(input: {
  pool: DatabasePool;
  catalogPool: DatabasePool;
  identityVerifier: IdentityVerifier;
  oidcIssuer?: string;
  webApplications?: WebApplicationConfig[];
  sessionIdleSeconds?: number;
  sessionAbsoluteSeconds?: number;
  drawpileExternalAuth?: DrawpileExternalAuthService;
  rockdevMediaGateway?: RockdevMediaGateway;
  piwigoProviderNamespace?: string;
  wabpProviderNamespace?: string;
  galleryServiceIdentityVerifier?: ServiceIdentityVerifier;
  catalogMediaObjectImporter?: CatalogMediaObjectImporter;
}) {
  const galleryApplication = input.webApplications?.find(
    (application) => application.applicationKey === "gallery",
  );
  const operatorConsoleConfigured = input.webApplications?.some(
    (application) => application.applicationKey === "operator-console",
  );
  const serviceAuthorizationConfigured =
    input.galleryServiceIdentityVerifier !== undefined &&
    input.wabpProviderNamespace !== undefined;
  if (
    (input.galleryServiceIdentityVerifier === undefined) !==
    (input.wabpProviderNamespace === undefined)
  ) {
    throw new Error(
      "WABP Gallery service authentication and its provider namespace must be configured together",
    );
  }
  if (
    input.piwigoProviderNamespace === undefined &&
    (galleryApplication !== undefined || serviceAuthorizationConfigured)
  ) {
    throw new Error(
      "Gallery integrations require the configured Piwigo provider namespace",
    );
  }
  if (
    input.piwigoProviderNamespace !== undefined &&
    galleryApplication === undefined &&
    !serviceAuthorizationConfigured
  ) {
    throw new Error(
      "The Piwigo provider namespace requires a Gallery browser or service integration",
    );
  }
  if (input.drawpileExternalAuth && input.webApplications) {
    const drawpileOrigin = input.drawpileExternalAuth.publicContract().origin;
    const rockdevApplication = input.webApplications.find(
      (application) =>
        application.applicationKey === "rockdev" && application.origin === drawpileOrigin,
    );
    if (
      !rockdevApplication
    ) {
      throw new Error(
        "Drawpile external authentication must use the exact Rockdev Drawpile origin",
      );
    }
  }
  const server = Fastify({ logger: true, trustProxy: false });
  void server.register(cookie);
  const webAuth =
    input.oidcIssuer && input.webApplications
      ? new WebAuthService(
          input.pool,
          input.oidcIssuer,
          input.webApplications,
          input.sessionIdleSeconds ?? 1_800,
          input.sessionAbsoluteSeconds ?? 43_200,
        )
      : undefined;
  const requirePrincipal = createRequirePrincipal(input.pool, input.identityVerifier, webAuth);
  const requireGalleryServiceIdentity = input.galleryServiceIdentityVerifier
    ? createRequireServiceIdentity(input.galleryServiceIdentityVerifier)
    : undefined;
  const access = new AccessService(input.pool);
  const gallery = galleryApplication && input.piwigoProviderNamespace
    ? new GalleryIntegrationService(input.pool, access, input.piwigoProviderNamespace)
    : undefined;
  const piwigoSubjectAuthorization =
    input.galleryServiceIdentityVerifier !== undefined &&
    input.wabpProviderNamespace !== undefined &&
    input.piwigoProviderNamespace !== undefined
      ? new PiwigoSubjectAuthorizationService(input.pool, access, {
          wabpProviderNamespace: input.wabpProviderNamespace,
          piwigoProviderNamespace: input.piwigoProviderNamespace,
        })
      : undefined;
  const piwigoActiveUsersFilter =
    input.galleryServiceIdentityVerifier !== undefined &&
    input.wabpProviderNamespace !== undefined &&
    input.piwigoProviderNamespace !== undefined
      ? new PiwigoActiveUsersFilterService(
          input.pool,
          access,
          input.piwigoProviderNamespace,
        )
      : undefined;
  const proposals = new CatalogProposalService(input.catalogPool);
  const proposalReviews = new CatalogProposalReviewService(input.catalogPool);
  const publications = new CatalogPublicationService(input.catalogPool);
  const catalogRead = new CatalogReadService(input.pool);
  const catalogMediaImports = new CatalogMediaImportService(
    input.catalogPool,
    input.catalogMediaObjectImporter,
    access,
  );
  const rockdevPhotos = new RockdevPhotoService(
    input.pool,
    access,
    input.rockdevMediaGateway,
  );
  const rockdevSites = new RockdevSiteService(input.pool, access);
  const rockdevPromotions = new RockdevPromotionService(input.pool, access);

  const requireCsrf = async (request: Parameters<typeof requirePrincipal>[0], reply: Parameters<typeof requirePrincipal>[1]) => {
    const principal = requireResolvedPrincipal(request);
    if (!isWebSessionPrincipal(principal)) {
      return;
    }
    if (!webAuth) {
      throw new Error("session principal resolved without web authentication service");
    }
    const application = webAuth.applicationForHost(request.headers.host);
    if (!application) {
      return reply.code(403).send({ error: "untrusted_host" });
    }
    if (request.headers.origin !== application.origin) {
      return reply.code(403).send({ error: "origin_validation_failed" });
    }
    const names = webAuth.cookieNames(application);
    const csrfHeader = request.headers[TOPOMARE_BROWSER_CSRF_HEADER_NAME];
    if (
      typeof csrfHeader !== "string" ||
      !webAuth.csrfMatches(principal, request.cookies[names.csrf], csrfHeader)
    ) {
      return reply.code(403).send({ error: "csrf_validation_failed" });
    }
  };

  const requireWebSession = async (
    request: Parameters<typeof requirePrincipal>[0],
    reply: Parameters<typeof requirePrincipal>[1],
  ) => {
    if (!isWebSessionPrincipal(requireResolvedPrincipal(request))) {
      return reply.code(403).send({ error: "browser_session_required" });
    }
  };

  const requireRockdevWebSession = async (
    request: Parameters<typeof requirePrincipal>[0],
    reply: Parameters<typeof requirePrincipal>[1],
  ) => {
    const principal = requireResolvedPrincipal(request);
    if (!isWebSessionPrincipal(principal)) {
      return reply.code(403).send({ error: "browser_session_required" });
    }
    const application = webAuth?.applicationForHost(request.headers.host);
    if (
      principal.applicationKey !== "rockdev" ||
      application?.applicationKey !== "rockdev"
    ) {
      return reply.code(403).send({ error: "rockdev_session_required" });
    }
  };

  const requireDrawpileWebSession = async (
    request: Parameters<typeof requirePrincipal>[0],
    reply: Parameters<typeof requirePrincipal>[1],
  ) => {
    await requireRockdevWebSession(request, reply);
    if (reply.sent) return;
    const application = webAuth?.applicationForHost(request.headers.host);
    if (
      !input.drawpileExternalAuth ||
      application?.origin !== input.drawpileExternalAuth.publicContract().origin
    ) {
      return reply.code(403).send({ error: "drawpile_origin_required" });
    }
  };

  const requireGalleryWebSession = async (
    request: Parameters<typeof requirePrincipal>[0],
    reply: Parameters<typeof requirePrincipal>[1],
  ) => {
    const principal = requireResolvedPrincipal(request);
    if (!isWebSessionPrincipal(principal)) {
      return reply.code(403).send({ error: "browser_session_required" });
    }
    const application = webAuth?.applicationForHost(request.headers.host);
    if (
      principal.applicationKey !== "gallery" ||
      application?.applicationKey !== "gallery"
    ) {
      return reply.code(403).send({ error: "gallery_session_required" });
    }
  };

  const requireCatalogWebSession = async (
    request: Parameters<typeof requirePrincipal>[0],
    reply: Parameters<typeof requirePrincipal>[1],
  ) => {
    const principal = requireResolvedPrincipal(request);
    if (!isWebSessionPrincipal(principal)) {
      return reply.code(403).send({ error: "browser_session_required" });
    }
    const application = webAuth?.applicationForHost(request.headers.host);
    if (
      principal.applicationKey !== "catalog" ||
      application?.applicationKey !== "catalog"
    ) {
      return reply.code(403).send({ error: "catalog_session_required" });
    }
  };

  const requireOperatorConsoleWebSession = async (
    request: Parameters<typeof requirePrincipal>[0],
    reply: Parameters<typeof requirePrincipal>[1],
  ) => {
    const principal = requireResolvedPrincipal(request);
    if (!isWebSessionPrincipal(principal)) {
      return reply.code(403).send({ error: "browser_session_required" });
    }
    const application = webAuth?.applicationForHost(request.headers.host);
    if (
      principal.applicationKey !== "operator-console" ||
      application?.applicationKey !== "operator-console"
    ) {
      return reply.code(403).send({ error: "operator_console_session_required" });
    }
  };

  const requireClimbingIngestWebSession = async (
    request: Parameters<typeof requirePrincipal>[0],
    reply: Parameters<typeof requirePrincipal>[1],
  ) => {
    const principal = requireResolvedPrincipal(request);
    if (!isWebSessionPrincipal(principal)) {
      return reply.code(403).send({ error: "browser_session_required" });
    }
    const application = webAuth?.applicationForHost(request.headers.host);
    if (
      principal.applicationKey !== CLIMBING_INGEST_APPLICATION_KEY ||
      application?.applicationKey !== CLIMBING_INGEST_APPLICATION_KEY
    ) {
      return reply.code(403).send({ error: "climbing_ingest_session_required" });
    }
  };

  const requireClimbingIngestHostSession = async (
    request: Parameters<typeof requirePrincipal>[0],
    reply: Parameters<typeof requirePrincipal>[1],
  ) => {
    const application = webAuth?.applicationForHost(request.headers.host);
    if (application?.applicationKey !== CLIMBING_INGEST_APPLICATION_KEY) {
      return;
    }
    return requireClimbingIngestWebSession(request, reply);
  };

  const setNoStore = async (
    _request: Parameters<typeof requirePrincipal>[0],
    reply: Parameters<typeof requirePrincipal>[1],
  ) => {
    reply.header("cache-control", "no-store");
  };

  const requireApplicationLaunch = async (
    request: Parameters<typeof requirePrincipal>[0],
    reply: Parameters<typeof requirePrincipal>[1],
  ) => {
    const principal = requireResolvedPrincipal(request);
    if (!isWebSessionPrincipal(principal) || !webAuth) return;
    const application = webAuth.applicationForHost(request.headers.host);
    if (!application) {
      return reply.code(403).send({ error: "untrusted_host" });
    }
    if (application.applicationKey === "hub") return;
    const decision = await access.check({
      userId: principal.userId,
      applicationKey: application.applicationKey,
      permissionKey: "app.launch",
    });
    if (!decision.allowed) {
      await input.pool.query(
        `
          INSERT INTO audit.events (
            actor_user_id, action, target_type, target_id, detail
          ) VALUES (
            $1, 'iam.application.entry_denied', 'iam.application', $2, $3::jsonb
          )
        `,
        [principal.userId, application.applicationKey, JSON.stringify({ reason: decision.reason })],
      );
      return reply.code(403).send({
        error: "application_access_denied",
        reason: decision.reason,
      });
    }
  };

  server.get("/health", async () => ({ status: "ok" }));

  server.get("/ready", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      const [runtimeResult, catalogResult] = await Promise.all([
        input.pool.query<{
          runtime_authority_ready: boolean;
          hub_registered: boolean;
          catalog_ready: boolean;
          rockdev_ready: boolean;
        }>(`
          SELECT
            current_user = 'topomare_runtime'
              AND NOT EXISTS (
                SELECT 1 FROM pg_tables
                WHERE schemaname = 'catalog'
                  AND (
                    has_table_privilege(
                      current_user,
                      quote_ident(schemaname) || '.' || quote_ident(tablename),
                      'INSERT'
                    )
                    OR has_table_privilege(
                      current_user,
                      quote_ident(schemaname) || '.' || quote_ident(tablename),
                      'UPDATE'
                    )
                    OR has_table_privilege(
                      current_user,
                      quote_ident(schemaname) || '.' || quote_ident(tablename),
                      'DELETE'
                    )
                    OR has_table_privilege(
                      current_user,
                      quote_ident(schemaname) || '.' || quote_ident(tablename),
                      'TRUNCATE'
                    )
                    OR EXISTS (
                      SELECT 1
                      FROM pg_attribute AS attribute
                      WHERE attribute.attrelid = (
                          quote_ident(schemaname) || '.' || quote_ident(tablename)
                        )::regclass
                        AND attribute.attnum > 0
                        AND NOT attribute.attisdropped
                        AND (
                          has_column_privilege(
                            current_user, attribute.attrelid, attribute.attname, 'INSERT'
                          )
                          OR has_column_privilege(
                            current_user, attribute.attrelid, attribute.attname, 'UPDATE'
                          )
                        )
                    )
                  )
              )
              AND coalesce(has_function_privilege(
                current_user,
                to_regprocedure('catalog.submit_sealed_rockdev_proposal(uuid,text)'),
                'EXECUTE'
              ), false) AS runtime_authority_ready,
            EXISTS (SELECT 1 FROM iam.applications WHERE key = 'hub') AS hub_registered,
            to_regclass('catalog.publication_proposals') IS NOT NULL AS catalog_ready,
            to_regclass('rockdev.development_sites') IS NOT NULL AS rockdev_ready
        `),
        input.catalogPool.query<{
          catalog_authority_ready: boolean;
        }>(`
          SELECT
            current_user = 'topomare_catalog_publisher'
              AND coalesce(has_table_privilege(
                current_user,
                to_regclass('catalog.publication_proposals'),
                'INSERT'
              ), false)
              AND coalesce(has_table_privilege(
                current_user,
                to_regclass('catalog.publication_proposals'),
                'UPDATE'
              ), false)
              AND NOT EXISTS (
                SELECT 1 FROM pg_tables
                WHERE schemaname IN ('iam', 'rockdev')
                  AND (
                    has_table_privilege(
                      current_user,
                      quote_ident(schemaname) || '.' || quote_ident(tablename),
                      'INSERT'
                    )
                    OR has_table_privilege(
                      current_user,
                      quote_ident(schemaname) || '.' || quote_ident(tablename),
                      'UPDATE'
                    )
                    OR has_table_privilege(
                      current_user,
                      quote_ident(schemaname) || '.' || quote_ident(tablename),
                      'DELETE'
                    )
                    OR has_table_privilege(
                      current_user,
                      quote_ident(schemaname) || '.' || quote_ident(tablename),
                      'TRUNCATE'
                    )
                    OR EXISTS (
                      SELECT 1
                      FROM pg_attribute AS attribute
                      WHERE attribute.attrelid = (
                          quote_ident(schemaname) || '.' || quote_ident(tablename)
                        )::regclass
                        AND attribute.attnum > 0
                        AND NOT attribute.attisdropped
                        AND (
                          has_column_privilege(
                            current_user, attribute.attrelid, attribute.attname, 'INSERT'
                          )
                          OR has_column_privilege(
                            current_user, attribute.attrelid, attribute.attname, 'UPDATE'
                          )
                        )
                    )
                  )
              )
              AND NOT coalesce(has_function_privilege(
                current_user,
                to_regprocedure('catalog.submit_sealed_rockdev_proposal(uuid,text)'),
                'EXECUTE'
              ), false) AS catalog_authority_ready
        `),
      ]);
      const runtimeState = runtimeResult.rows[0];
      const catalogState = catalogResult.rows[0];
      if (
        !runtimeState?.runtime_authority_ready ||
        !runtimeState.hub_registered ||
        !runtimeState.catalog_ready ||
        !runtimeState.rockdev_ready ||
        !catalogState?.catalog_authority_ready
      ) {
        return reply.code(503).send({ status: "not_ready" });
      }
      return { status: "ready" };
    } catch {
      return reply.code(503).send({ status: "not_ready" });
    }
  });

  server.get("/v1/auth/login", { preHandler: setNoStore }, async (request, reply) => {
    if (!webAuth) {
      return reply.code(503).send({ error: "browser_auth_not_configured" });
    }
    const application = webAuth.applicationForHost(request.headers.host);
    if (!application) {
      return reply.code(400).send({ error: "untrusted_host" });
    }
    const query = request.query as { returnTo?: unknown };
    if (query.returnTo !== undefined && typeof query.returnTo !== "string") {
      return reply.code(400).send({ error: "invalid_return_to" });
    }
    try {
      const begun = await webAuth.beginLogin(application, query.returnTo);
      const names = webAuth.cookieNames(application);
      reply.setCookie(names.login, begun.browserNonce, {
        path: "/",
        secure: names.secure,
        sameSite: "lax",
        httpOnly: true,
        maxAge: 600,
      });
      return reply.redirect(begun.authorizationUrl.href);
    } catch {
      return reply.code(400).send({ error: "login_start_failed" });
    }
  });

  server.get("/v1/auth/callback", { preHandler: setNoStore }, async (request, reply) => {
    if (!webAuth) {
      return reply.code(503).send({ error: "browser_auth_not_configured" });
    }
    const application = webAuth.applicationForHost(request.headers.host);
    if (!application) {
      return reply.code(400).send({ error: "untrusted_host" });
    }
    const query = request.query as { state?: unknown };
    if (typeof query.state !== "string" || query.state.length === 0) {
      return reply.code(400).send({ error: "invalid_callback" });
    }

    const names = webAuth.cookieNames(application);
    const browserNonce = request.cookies[names.login];
    if (!browserNonce) {
      return reply.code(401).send({ error: "login_callback_failed" });
    }
    reply.clearCookie(names.login, {
      path: "/",
      secure: names.secure,
      sameSite: "lax",
      httpOnly: true,
    });

    try {
      const externalUrl = new URL(`/api${request.url}`, application.origin);
      const completed = await webAuth.completeLogin(
        application,
        externalUrl,
        query.state,
        browserNonce,
      );
      const cookieOptions = {
        path: "/",
        secure: names.secure,
        sameSite: "lax" as const,
        maxAge: input.sessionAbsoluteSeconds ?? 43_200,
      };
      reply.setCookie(names.session, completed.sessionToken, {
        ...cookieOptions,
        httpOnly: true,
      });
      reply.setCookie(names.csrf, completed.csrfToken, {
        ...cookieOptions,
        httpOnly: false,
      });
      return reply.redirect(completed.returnTo);
    } catch {
      return reply.code(401).send({ error: "login_callback_failed" });
    }
  });

  server.get(
    "/v1/auth/session",
    { preHandler: [setNoStore, requirePrincipal, requireWebSession, requireApplicationLaunch] },
    async (request) => {
      const principal = requireResolvedPrincipal(request);
      return {
        authenticated: true,
        user: { id: principal.userId, displayName: principal.displayName },
      };
    },
  );

  if (operatorConsoleConfigured) {
    server.get(
      "/v1/integrations/operator-console/session",
      {
        preHandler: [
          setNoStore,
          requirePrincipal,
          requireWebSession,
          requireOperatorConsoleWebSession,
        ],
      },
      async (request) => {
        const principal = requireResolvedPrincipal(request);
        const application = webAuth?.applicationForHost(request.headers.host);
        if (!application) {
          throw new Error("operator-console session resolved without its exact application");
        }
        return OperatorConsoleSessionV1Schema.parse({
          schemaVersion: 1,
          applicationKey: "operator-console",
          origin: application.origin,
          topomareUserId: principal.userId,
          accountStatus: "ACTIVE",
          permissions: { launch: true, full: true },
        });
      },
    );
  }

  if (gallery) {
    server.get(
      "/v1/integrations/piwigo/session-projection",
      {
        preHandler: [
          setNoStore,
          requirePrincipal,
          requireWebSession,
          requireGalleryWebSession,
        ],
      },
      async (request, reply) => {
        const principal = requireResolvedPrincipal(request);
        try {
          return await gallery.projectBrowserSession(principal.userId);
        } catch (error) {
          if (!(error instanceof GalleryIntegrationError)) throw error;
          if (error.code === "account_inactive" || error.code === "access_denied") {
            return reply.code(403).send({
              error: "gallery_access_denied",
              ...(error.permission ? { requiredPermission: error.permission } : {}),
              ...(error.accessReason ? { reason: error.accessReason } : {}),
            });
          }
          return reply.code(409).send({ error: "piwigo_projection_unavailable" });
        }
      },
    );
  }

  if (
    piwigoSubjectAuthorization &&
    piwigoActiveUsersFilter &&
    requireGalleryServiceIdentity
  ) {
    server.post(
      "/v1/integrations/piwigo/authorize-service-operation",
      { preHandler: [setNoStore, requireGalleryServiceIdentity] },
      async (request, reply) => {
        const parsed = PiwigoServiceOperationAuthorizationRequestV1Schema.safeParse(
          request.body,
        );
        if (!parsed.success) {
          return reply.code(400).send({
            error: "invalid_gallery_service_operation_authorization_request",
            issues: parsed.error.issues,
          });
        }
        return PiwigoServiceOperationAuthorizationResponseV1Schema.parse({
          schemaVersion: 1,
          operation: parsed.data.operation,
          authorized: true,
        });
      },
    );

    server.post(
      "/v1/integrations/piwigo/authorize-subject",
      { preHandler: [setNoStore, requireGalleryServiceIdentity] },
      async (request, reply) => {
        const parsed = PiwigoSubjectAuthorizationRequestV1Schema.safeParse(request.body);
        if (!parsed.success) {
          return reply.code(400).send({
            error: "invalid_gallery_subject_authorization_request",
            issues: parsed.error.issues,
          });
        }
        try {
          return await piwigoSubjectAuthorization.authorize(parsed.data);
        } catch (error) {
          if (error instanceof PiwigoSubjectAuthorizationError) {
            if (
              error.code === "projection_missing" ||
              error.code === "projection_ambiguous" ||
              error.code === "projection_invalid"
            ) {
              return reply.code(409).send({ error: "piwigo_projection_unavailable" });
            }
            return reply.code(403).send({ error: "gallery_subject_authorization_denied" });
          }
          request.log.error({ err: error }, "WABP Gallery subject authorization failed closed");
          return reply.code(503).send({ error: "gallery_subject_authorization_unavailable" });
        }
      },
    );

    server.post(
      "/v1/integrations/piwigo/filter-active-users",
      { preHandler: [setNoStore, requireGalleryServiceIdentity] },
      async (request, reply) => {
        const parsed = PiwigoActiveUsersFilterRequestV1Schema.safeParse(request.body);
        if (!parsed.success) {
          return reply.code(400).send({
            error: "invalid_gallery_active_users_filter_request",
          });
        }
        try {
          return await piwigoActiveUsersFilter.filter(parsed.data);
        } catch (error) {
          if (
            error instanceof PiwigoActiveUsersFilterError &&
            error.code === "piwigo_namespace_mismatch"
          ) {
            return reply.code(403).send({ error: "gallery_active_users_filter_denied" });
          }
          request.log.error(
            { err: error },
            "WABP Gallery active-user filtering failed closed",
          );
          return reply.code(503).send({
            error: "gallery_active_users_filter_unavailable",
          });
        }
      },
    );
  }

  server.post(
    "/v1/auth/logout",
    { preHandler: [setNoStore, requirePrincipal, requireWebSession, requireCsrf] },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      if (isWebSessionPrincipal(principal) && webAuth) {
        await webAuth.revokeSession(principal, "user_logout");
        const application = webAuth.applicationForHost(request.headers.host);
        if (application) {
          const names = webAuth.cookieNames(application);
          const clearOptions = {
            path: "/",
            secure: names.secure,
            sameSite: "lax" as const,
          };
          reply.clearCookie(names.session, { ...clearOptions, httpOnly: true });
          reply.clearCookie(names.csrf, { ...clearOptions, httpOnly: false });
        }
      }
      return reply.code(204).send();
    },
  );

  server.get("/v1/me", { preHandler: requirePrincipal }, async (request) => {
    const principal = requireResolvedPrincipal(request);
    return { id: principal.userId, displayName: principal.displayName };
  });

  server.get("/v1/me/applications", { preHandler: requirePrincipal }, async (request) => {
    const principal = requireResolvedPrincipal(request);
    return { applications: await access.launchableApplications(principal.userId) };
  });

  server.get(
    "/v1/integrations/climbing-ingest/submission-authorization",
    {
      preHandler: [
        setNoStore,
        requirePrincipal,
        requireWebSession,
        requireClimbingIngestWebSession,
      ],
    },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const decision = await access.check({
        userId: principal.userId,
        applicationKey: CLIMBING_INGEST_APPLICATION_KEY,
        permissionKey: CLIMBING_INGEST_SUBMIT_PERMISSION_KEY,
      });
      if (!decision.allowed) {
        return reply.code(403).send(
          ClimbingIngestSubmissionAuthorizationDeniedSchema.parse({
            error: CLIMBING_INGEST_SUBMISSION_AUTHORIZATION_DENIED_ERROR,
          }),
        );
      }
      return ClimbingIngestSubmissionAuthorizationV1Schema.parse({
        schemaVersion: 1,
        authorized: true,
        applicationKey: CLIMBING_INGEST_APPLICATION_KEY,
        permissionKey: CLIMBING_INGEST_SUBMIT_PERMISSION_KEY,
        topomareUserId: principal.userId,
        accountStatus: "ACTIVE",
      });
    },
  );

  server.get(
    "/v1/catalog/search",
    { preHandler: [requirePrincipal, requireClimbingIngestHostSession] },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const decision = await access.check({
        userId: principal.userId,
        applicationKey: "catalog",
        permissionKey: "catalog.view",
      });
      if (!decision.allowed) {
        return reply.code(403).send({ error: "permission_denied", reason: decision.reason });
      }
      const parsed = CatalogSearchQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.code(400).send({ error: "invalid_query", issues: parsed.error.issues });
      }
      return catalogRead.search({
        query: parsed.data.q,
        ...(parsed.data.entityKind ? { entityKind: parsed.data.entityKind } : {}),
        ...(parsed.data.placeKind ? { placeKind: parsed.data.placeKind } : {}),
        ...(parsed.data.gradeSystem ? { gradeSystem: parsed.data.gradeSystem } : {}),
        ...(parsed.data.ancestorId ? { ancestorId: parsed.data.ancestorId } : {}),
        sort: parsed.data.sort,
        direction: parsed.data.direction,
        limit: parsed.data.limit,
        offset: parsed.data.offset,
      });
    },
  );

  server.get(
    "/v1/catalog/tree",
    { preHandler: [requirePrincipal, requireClimbingIngestHostSession] },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const decision = await access.check({
        userId: principal.userId,
        applicationKey: "catalog",
        permissionKey: "catalog.view",
      });
      if (!decision.allowed) {
        return reply.code(403).send({ error: "permission_denied", reason: decision.reason });
      }
      const parsed = CatalogTreeQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.code(400).send({ error: "invalid_parent_id", issues: parsed.error.issues });
      }
      return {
        nodes: await catalogRead.tree({
          ...(parsed.data.parentId ? { parentId: parsed.data.parentId } : {}),
          sort: parsed.data.sort,
          direction: parsed.data.direction,
        }),
      };
    },
  );

  server.get(
    "/v1/catalog/review/proposals",
    {
      preHandler: [
        setNoStore,
        requirePrincipal,
        requireWebSession,
        requireCatalogWebSession,
        requireApplicationLaunch,
      ],
    },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const parsed = CatalogProposalReviewQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.code(400).send({ error: "invalid_review_query", issues: parsed.error.issues });
      }
      return proposalReviews.list(principal.userId, {
        query: parsed.data.q,
        ...(parsed.data.sourceSystem ? { sourceSystem: parsed.data.sourceSystem } : {}),
        ...(parsed.data.state ? { state: parsed.data.state } : {}),
        ...(parsed.data.entityKind ? { entityKind: parsed.data.entityKind } : {}),
        sort: parsed.data.sort,
        direction: parsed.data.direction,
        limit: parsed.data.limit,
        offset: parsed.data.offset,
      });
    },
  );

  server.get(
    "/v1/catalog/review/proposals/:proposalId",
    {
      preHandler: [
        setNoStore,
        requirePrincipal,
        requireWebSession,
        requireCatalogWebSession,
        requireApplicationLaunch,
      ],
    },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const params = CatalogProposalParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: "invalid_proposal_id", issues: params.error.issues });
      }
      try {
        return await proposalReviews.detail(principal.userId, params.data.proposalId);
      } catch (error) {
        if (!(error instanceof CatalogProposalReviewError)) throw error;
        const statusCode = error.code === "permission_denied"
          ? 403
          : error.code === "proposal_not_found"
            ? 404
            : 409;
        return reply.code(statusCode).send({ error: error.code, message: error.message });
      }
    },
  );

  server.post(
    "/v1/catalog/review/proposals/:proposalId/decision",
    {
      preHandler: [
        setNoStore,
        requirePrincipal,
        requireWebSession,
        requireCatalogWebSession,
        requireApplicationLaunch,
        requireCsrf,
      ],
    },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const params = CatalogProposalParamsSchema.safeParse(request.params);
      const body = CatalogProposalDispositionRequestSchema.safeParse(request.body);
      if (!params.success || !body.success) {
        return reply.code(400).send({
          error: "invalid_review_decision",
          issues: [
            ...(params.success ? [] : params.error.issues),
            ...(body.success ? [] : body.error.issues),
          ],
        });
      }
      try {
        const result = await proposalReviews.decide(
          principal.userId,
          params.data.proposalId,
          body.data,
        );
        return reply.code(result.created ? 201 : 200).send(result);
      } catch (error) {
        if (!(error instanceof CatalogProposalReviewError)) throw error;
        const statusCode = error.code === "permission_denied"
          ? 403
          : error.code === "proposal_not_found"
            ? 404
            : 409;
        return reply.code(statusCode).send({ error: error.code, message: error.message });
      }
    },
  );

  server.post(
    "/v1/catalog/review/proposals/:proposalId/media-import",
    {
      preHandler: [
        setNoStore,
        requirePrincipal,
        requireWebSession,
        requireCatalogWebSession,
        requireApplicationLaunch,
        requireCsrf,
      ],
    },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const params = CatalogProposalParamsSchema.safeParse(request.params);
      const body = CatalogRockdevMediaImportRequestV1Schema.safeParse(request.body);
      if (!params.success || !body.success) {
        return reply.code(400).send({
          error: "invalid_catalog_media_import",
          issues: [
            ...(params.success ? [] : params.error.issues),
            ...(body.success ? [] : body.error.issues),
          ],
        });
      }
      try {
        const result = await catalogMediaImports.importRockdevProposal(
          principal.userId,
          params.data.proposalId,
          body.data,
        );
        return reply.code(result.created ? 201 : 200).send(result);
      } catch (error) {
        if (!(error instanceof CatalogMediaImportError)) throw error;
        const statusCode = error.code === "permission_denied"
          ? 403
          : error.code === "proposal_not_found"
            ? 404
            : error.code === "importer_unavailable" || error.code === "media_copy_failed"
              ? 503
              : 409;
        return reply.code(statusCode).send({
          error: error.code,
          message: error.message,
          ...(error.accessReason ? { reason: error.accessReason } : {}),
        });
      }
    },
  );

  server.post(
    "/v1/catalog/proposals",
    { preHandler: [requirePrincipal, requireClimbingIngestHostSession, requireCsrf] },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const parsed = CatalogProposalEnvelopeV1Schema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "invalid_proposal", issues: parsed.error.issues });
      }
      if (parsed.data.submittedByUserId !== principal.userId) {
        return reply.code(403).send({ error: "submitter_mismatch" });
      }

      if (parsed.data.sourceSystem === "ROCKDEV") {
        return reply.code(409).send({
          error: "rockdev_snapshot_submission_required",
          message: "Rockdev proposals are submitted only from immutable curator snapshots",
        });
      }

      const decision = await access.check({
        userId: principal.userId,
        applicationKey: "climbing-ingest",
        permissionKey: "climbing_ingest.submit",
      });
      if (!decision.allowed) {
        return reply.code(403).send({ error: "permission_denied", reason: decision.reason });
      }

      try {
        const stored = await proposals.submit(parsed.data);
        return reply.code(stored.created ? 201 : 200).send(stored);
      } catch (error) {
        if (error instanceof ProposalConflictError) {
          return reply.code(409).send({ error: "idempotency_conflict" });
        }
        throw error;
      }
    },
  );

  server.post(
    "/v1/catalog/proposals/:proposalId/publish",
    { preHandler: [requirePrincipal, requireCsrf] },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const params = CatalogProposalParamsSchema.safeParse(request.params);
      const body = CatalogPublicationBodySchema.safeParse(request.body);
      if (!params.success || !body.success) {
        return reply.code(400).send({
          error: "invalid_publication_request",
          issues: [
            ...(params.success ? [] : params.error.issues),
            ...(body.success ? [] : body.error.issues),
          ],
        });
      }

      try {
        const result = await publications.publish(
          { proposalId: params.data.proposalId, ...body.data },
          principal.userId,
        );
        return reply.code(result.created ? 201 : 200).send(result);
      } catch (error) {
        if (error instanceof CatalogPublicationError) {
          const statusCode =
            error.code === "permission_denied"
              ? 403
              : error.code === "proposal_not_found"
                ? 404
                : 409;
          return reply.code(statusCode).send({ error: error.code, message: error.message });
        }
        throw error;
      }
    },
  );

  const rockdevSiteErrorResponse = (
    error: unknown,
    reply: Parameters<typeof requirePrincipal>[1],
  ) => {
    if (!(error instanceof RockdevSiteWorkflowError)) throw error;
    const statusCode =
      error.code === "permission_denied"
        ? 403
        : error.code === "site_not_found"
          ? 404
          : error.code === "invalid_transition"
            ? 400
            : 409;
    return reply.code(statusCode).send({
      error: error.code,
      message: error.message,
      ...(error.permission ? { requiredPermission: error.permission } : {}),
      ...(error.accessReason ? { reason: error.accessReason } : {}),
    });
  };

  server.get(
    "/v1/rockdev/sites",
    {
      preHandler: [
        setNoStore,
        requirePrincipal,
        requireWebSession,
        requireApplicationLaunch,
        requireRockdevWebSession,
      ],
    },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const query = RockdevSiteListQuerySchema.safeParse(request.query);
      if (!query.success) {
        return reply.code(400).send({
          error: "invalid_rockdev_site_query",
          issues: query.error.issues,
        });
      }
      try {
        return await rockdevSites.list(principal.userId, {
          query: query.data.q,
          ...(query.data.state ? { state: query.data.state } : {}),
          ...(query.data.west !== undefined &&
            query.data.south !== undefined &&
            query.data.east !== undefined &&
            query.data.north !== undefined
            ? {
                bounds: {
                  west: query.data.west,
                  south: query.data.south,
                  east: query.data.east,
                  north: query.data.north,
                },
              }
            : {}),
          limit: query.data.limit,
          offset: query.data.offset,
        });
      } catch (error) {
        return rockdevSiteErrorResponse(error, reply);
      }
    },
  );

  server.post(
    "/v1/rockdev/sites",
    {
      preHandler: [
        setNoStore,
        requirePrincipal,
        requireWebSession,
        requireApplicationLaunch,
        requireRockdevWebSession,
        requireCsrf,
      ],
    },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const body = RockdevSiteCreateRequestSchema.safeParse(request.body);
      if (!body.success) {
        return reply.code(400).send({
          error: "invalid_rockdev_site_creation",
          issues: body.error.issues,
        });
      }
      try {
        const response = await rockdevSites.create(principal.userId, body.data);
        return reply.code(response.replayed ? 200 : 201).send(response);
      } catch (error) {
        return rockdevSiteErrorResponse(error, reply);
      }
    },
  );

  server.post(
    "/v1/rockdev/sites/:siteId/transitions",
    {
      preHandler: [
        setNoStore,
        requirePrincipal,
        requireWebSession,
        requireApplicationLaunch,
        requireRockdevWebSession,
        requireCsrf,
      ],
    },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const params = RockdevSiteParamsSchema.safeParse(request.params);
      const body = RockdevSiteTransitionRequestSchema.safeParse(request.body);
      if (!params.success || !body.success) {
        return reply.code(400).send({
          error: "invalid_rockdev_site_transition",
          issues: [
            ...(params.success ? [] : params.error.issues),
            ...(body.success ? [] : body.error.issues),
          ],
        });
      }
      try {
        return await rockdevSites.transition(
          principal.userId,
          params.data.siteId,
          body.data,
        );
      } catch (error) {
        return rockdevSiteErrorResponse(error, reply);
      }
    },
  );

  const rockdevMediaErrorResponse = (
    error: unknown,
    reply: Parameters<typeof requirePrincipal>[1],
  ) => {
    if (!(error instanceof RockdevPhotoPolicyError)) throw error;
    const statusCode =
      error.code === "permission_denied" ||
      error.code === "not_photo_uploader" ||
      error.code === "photo_frozen" ||
      error.code === "upload_not_owned"
        ? 403
        : error.code === "site_not_found" ||
            error.code === "boulder_not_found" ||
            error.code === "photo_not_found" ||
            error.code === "drawing_not_found" ||
            error.code === "upload_not_found"
          ? 404
          : error.code === "media_gateway_unavailable"
            ? 503
            : 409;
    return reply.code(statusCode).send({
      error: error.code,
      message: error.message,
      ...(error.permission ? { requiredPermission: error.permission } : {}),
      ...(error.accessReason ? { reason: error.accessReason } : {}),
    });
  };

  const rockdevBrowserReadHandlers = [
    setNoStore,
    requirePrincipal,
    requireWebSession,
    requireApplicationLaunch,
    requireRockdevWebSession,
  ];
  const rockdevBrowserMutationHandlers = [
    ...rockdevBrowserReadHandlers,
    requireCsrf,
  ];

  const rockdevPromotionErrorResponse = (
    error: unknown,
    reply: Parameters<typeof requirePrincipal>[1],
  ) => {
    if (!(error instanceof RockdevPromotionError)) throw error;
    const statusCode =
      error.code === "permission_denied"
        ? 403
        : error.code === "site_not_found" || error.code === "snapshot_not_found"
          ? 404
          : 409;
    return reply.code(statusCode).send({
      error: error.code,
      message: error.message,
      ...(error.accessReason ? { reason: error.accessReason } : {}),
    });
  };

  server.get(
    "/v1/rockdev/sites/:siteId/promotion-status",
    { preHandler: rockdevBrowserReadHandlers },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const params = RockdevSiteParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({
          error: "invalid_rockdev_promotion_site",
          issues: params.error.issues,
        });
      }
      try {
        return await rockdevPromotions.latestStatus(principal.userId, params.data.siteId);
      } catch (error) {
        return rockdevPromotionErrorResponse(error, reply);
      }
    },
  );

  server.get(
    "/v1/rockdev/sites/:siteId/promotion-readiness",
    { preHandler: rockdevBrowserReadHandlers },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const params = RockdevSiteParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({
          error: "invalid_rockdev_promotion_site",
          issues: params.error.issues,
        });
      }
      try {
        return await rockdevPromotions.readiness(principal.userId, params.data.siteId);
      } catch (error) {
        return rockdevPromotionErrorResponse(error, reply);
      }
    },
  );

  server.post(
    "/v1/rockdev/sites/:siteId/promotion-snapshots",
    { preHandler: rockdevBrowserMutationHandlers },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const params = RockdevSiteParamsSchema.safeParse(request.params);
      const body = RockdevPromotionSnapshotRequestSchema.safeParse(request.body);
      if (!params.success || !body.success) {
        return reply.code(400).send({
          error: "invalid_rockdev_promotion_snapshot",
          issues: [
            ...(params.success ? [] : params.error.issues),
            ...(body.success ? [] : body.error.issues),
          ],
        });
      }
      try {
        const result = await rockdevPromotions.createSnapshot(
          principal.userId,
          params.data.siteId,
          body.data,
        );
        return reply.code(result.created ? 201 : 200).send(result);
      } catch (error) {
        return rockdevPromotionErrorResponse(error, reply);
      }
    },
  );

  server.get(
    "/v1/rockdev/promotion-snapshots/:snapshotId",
    { preHandler: rockdevBrowserReadHandlers },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const params = RockdevPromotionSnapshotParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({
          error: "invalid_rockdev_promotion_snapshot_id",
          issues: params.error.issues,
        });
      }
      try {
        return await rockdevPromotions.status(principal.userId, params.data.snapshotId);
      } catch (error) {
        return rockdevPromotionErrorResponse(error, reply);
      }
    },
  );

  server.post(
    "/v1/rockdev/promotion-snapshots/:snapshotId/catalog-submission",
    { preHandler: rockdevBrowserMutationHandlers },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const params = RockdevPromotionSnapshotParamsSchema.safeParse(request.params);
      const body = RockdevCatalogProposalRequestSchema.safeParse(request.body);
      if (!params.success || !body.success) {
        return reply.code(400).send({
          error: "invalid_rockdev_catalog_submission",
          issues: [
            ...(params.success ? [] : params.error.issues),
            ...(body.success ? [] : body.error.issues),
          ],
        });
      }
      try {
        const result = await rockdevPromotions.submitSnapshot(
          principal.userId,
          params.data.snapshotId,
          body.data,
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) {
        return rockdevPromotionErrorResponse(error, reply);
      }
    },
  );

  server.get(
    "/v1/rockdev/sites/:siteId/media",
    { preHandler: rockdevBrowserReadHandlers },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const params = RockdevSiteParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({
          error: "invalid_rockdev_media_site",
          issues: params.error.issues,
        });
      }
      try {
        return await rockdevPhotos.listSiteMedia(principal.userId, params.data.siteId);
      } catch (error) {
        return rockdevMediaErrorResponse(error, reply);
      }
    },
  );

  server.post(
    "/v1/rockdev/sites/:siteId/boulders",
    { preHandler: rockdevBrowserMutationHandlers },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const params = RockdevSiteParamsSchema.safeParse(request.params);
      const body = RockdevBoulderCreateRequestSchema.safeParse(request.body);
      if (!params.success || !body.success) {
        return reply.code(400).send({
          error: "invalid_rockdev_boulder_creation",
          issues: [
            ...(params.success ? [] : params.error.issues),
            ...(body.success ? [] : body.error.issues),
          ],
        });
      }
      try {
        const result = await rockdevPhotos.createBoulder(
          principal.userId,
          params.data.siteId,
          body.data,
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) {
        return rockdevMediaErrorResponse(error, reply);
      }
    },
  );

  server.post(
    "/v1/rockdev/boulders/:boulderId/photo-uploads",
    { preHandler: rockdevBrowserMutationHandlers },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const params = RockdevBoulderParamsSchema.safeParse(request.params);
      const body = RockdevPhotoUploadIntentRequestSchema.safeParse(request.body);
      if (!params.success || !body.success) {
        return reply.code(400).send({
          error: "invalid_rockdev_photo_upload_intent",
          issues: [
            ...(params.success ? [] : params.error.issues),
            ...(body.success ? [] : body.error.issues),
          ],
        });
      }
      try {
        return reply.code(201).send(
          await rockdevPhotos.createUploadIntent(
            principal.userId,
            params.data.boulderId,
            body.data,
          ),
        );
      } catch (error) {
        return rockdevMediaErrorResponse(error, reply);
      }
    },
  );

  server.post(
    "/v1/rockdev/photo-uploads/:uploadId/complete",
    { preHandler: rockdevBrowserMutationHandlers },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const params = RockdevUploadParamsSchema.safeParse(request.params);
      const body = RockdevPhotoUploadCompletionRequestSchema.safeParse(request.body);
      if (!params.success || !body.success) {
        return reply.code(400).send({
          error: "invalid_rockdev_photo_upload_completion",
          issues: [
            ...(params.success ? [] : params.error.issues),
            ...(body.success ? [] : body.error.issues),
          ],
        });
      }
      try {
        return await rockdevPhotos.completeUpload(
          principal.userId,
          params.data.uploadId,
          body.data,
        );
      } catch (error) {
        return rockdevMediaErrorResponse(error, reply);
      }
    },
  );

  server.get(
    "/v1/rockdev/photos/:photoId/read-authorization",
    { preHandler: rockdevBrowserReadHandlers },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const params = RockdevPhotoParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({
          error: "invalid_rockdev_photo_read_authorization",
          issues: params.error.issues,
        });
      }
      try {
        return await rockdevPhotos.authorizePhotoRead(principal.userId, params.data.photoId);
      } catch (error) {
        return rockdevMediaErrorResponse(error, reply);
      }
    },
  );

  server.post(
    "/v1/rockdev/photos/:photoId/topo",
    { preHandler: rockdevBrowserMutationHandlers },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const params = RockdevPhotoParamsSchema.safeParse(request.params);
      const body = RockdevTopoStartRequestSchema.safeParse(request.body);
      if (!params.success || !body.success) {
        return reply.code(400).send({
          error: "invalid_rockdev_topo_start",
          issues: [
            ...(params.success ? [] : params.error.issues),
            ...(body.success ? [] : body.error.issues),
          ],
        });
      }
      try {
        const result = await rockdevPhotos.startTopo(
          principal.userId,
          params.data.photoId,
          body.data,
        );
        return reply.code(result.created ? 201 : 200).send(result);
      } catch (error) {
        return rockdevMediaErrorResponse(error, reply);
      }
    },
  );

  server.post(
    "/v1/rockdev/drawing-documents/:drawingDocumentId/lines",
    { preHandler: rockdevBrowserMutationHandlers },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const params = RockdevDrawingParamsSchema.safeParse(request.params);
      const body = RockdevLineCreateRequestSchema.safeParse(request.body);
      if (!params.success || !body.success) {
        return reply.code(400).send({
          error: "invalid_rockdev_topo_line",
          issues: [
            ...(params.success ? [] : params.error.issues),
            ...(body.success ? [] : body.error.issues),
          ],
        });
      }
      try {
        const result = await rockdevPhotos.createLine(
          principal.userId,
          params.data.drawingDocumentId,
          body.data,
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) {
        return rockdevMediaErrorResponse(error, reply);
      }
    },
  );

  if (input.drawpileExternalAuth) {
    server.get("/v1/drawpile/auth/contract", async (_request, reply) => {
      reply.header("cache-control", "no-store");
      return input.drawpileExternalAuth!.publicContract();
    });
    server.get(
      "/v1/drawpile/identity",
      { preHandler: [setNoStore, requirePrincipal, requireDrawpileWebSession] },
      async (request, reply) => {
        const principal = requireResolvedPrincipal(request);
        try {
          return await input.drawpileExternalAuth!.identity(principal.userId);
        } catch (error) {
          if (error instanceof DrawpileExternalAuthError) {
            const statusCode = error.code === "access_denied" ? 403 : 503;
            return reply.code(statusCode).send({ error: error.code });
          }
          throw error;
        }
      },
    );
    server.post(
      "/v1/drawpile/auth",
      { preHandler: [setNoStore, requirePrincipal, requireDrawpileWebSession, requireCsrf] },
      async (request, reply) => {
        const principal = requireResolvedPrincipal(request);
        try {
          return await input.drawpileExternalAuth!.authenticate(principal.userId, request.body);
        } catch (error) {
          if (error instanceof DrawpileExternalAuthError) {
            const statusCode =
              error.code === "invalid_request"
                ? 400
                : error.code === "access_denied"
                  ? 403
                  : 503;
            return reply.code(statusCode).send({ error: error.code });
          }
          throw error;
        }
      },
    );
  }

  server.delete(
    "/v1/rockdev/photos/:photoId",
    { preHandler: rockdevBrowserMutationHandlers },
    async (request, reply) => {
      const principal = requireResolvedPrincipal(request);
      const params = RockdevPhotoParamsSchema.safeParse(request.params);
      const body = RockdevPhotoDeleteRequestSchema.safeParse(request.body);
      if (!params.success || !body.success) {
        return reply.code(400).send({
          error: "invalid_photo_deletion_request",
          issues: [
            ...(params.success ? [] : params.error.issues),
            ...(body.success ? [] : body.error.issues),
          ],
        });
      }
      try {
        return await rockdevPhotos.deletePhoto({
          photoId: params.data.photoId,
          actorUserId: principal.userId,
          reason: body.data.reason,
        });
      } catch (error) {
        return rockdevMediaErrorResponse(error, reply);
      }
    },
  );

  return server;
}
