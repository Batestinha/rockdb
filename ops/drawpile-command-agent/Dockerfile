# syntax=docker/dockerfile:1.7@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e

ARG TOPOMARE_NODE_IMAGE
ARG TOPOMARE_DRAWPILE_NATIVE_IMAGE

FROM ${TOPOMARE_DRAWPILE_NATIVE_IMAGE} AS native-runtime
FROM ${TOPOMARE_NODE_IMAGE} AS node-runtime

FROM node-runtime AS build
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/migration-tools/package.json packages/migration-tools/package.json
COPY packages/pixel-decoder/package.json packages/pixel-decoder/package.json
COPY packages/web-ui/package.json packages/web-ui/package.json
COPY services/api/package.json services/api/package.json
COPY services/drawpile-command-agent/package.json services/drawpile-command-agent/package.json
COPY services/media-gateway/package.json services/media-gateway/package.json
COPY services/media-retention-worker/package.json services/media-retention-worker/package.json
COPY services/mergin-attachment-worker/package.json services/mergin-attachment-worker/package.json
COPY apps/catalog-web/package.json apps/catalog-web/package.json
COPY apps/hub-web/package.json apps/hub-web/package.json
COPY apps/rockdev-web/package.json apps/rockdev-web/package.json
RUN npm ci
COPY tsconfig.base.json ./
COPY packages/contracts packages/contracts
COPY packages/pixel-decoder packages/pixel-decoder
COPY services/drawpile-command-agent services/drawpile-command-agent
RUN npm --workspace @topomare/contracts run build \
    && npm --workspace @topomare/pixel-decoder run build \
    && npm --workspace @topomare/drawpile-command-agent run build

FROM node-runtime AS production-dependencies
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/migration-tools/package.json packages/migration-tools/package.json
COPY packages/pixel-decoder/package.json packages/pixel-decoder/package.json
COPY packages/web-ui/package.json packages/web-ui/package.json
COPY services/api/package.json services/api/package.json
COPY services/drawpile-command-agent/package.json services/drawpile-command-agent/package.json
COPY services/media-gateway/package.json services/media-gateway/package.json
COPY services/media-retention-worker/package.json services/media-retention-worker/package.json
COPY services/mergin-attachment-worker/package.json services/mergin-attachment-worker/package.json
COPY apps/catalog-web/package.json apps/catalog-web/package.json
COPY apps/hub-web/package.json apps/hub-web/package.json
COPY apps/rockdev-web/package.json apps/rockdev-web/package.json
RUN npm ci --omit=dev --workspace @topomare/drawpile-command-agent --include-workspace-root=false

FROM native-runtime AS drawpile-command-agent
USER root
WORKDIR /app
ENV NODE_ENV=production
COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node
# The pinned Node Alpine release carries newer backwards-compatible GCC runtime
# libraries than the Drawpile 2.3.0 Alpine base. Keep Node and the native helper
# in one process namespace without installing mutable repository packages.
COPY --from=node-runtime /usr/lib/libgcc_s.so.1 /usr/lib/libgcc_s.so.1
COPY --from=node-runtime /usr/lib/libstdc++.so.6 /usr/lib/libstdc++.so.6
COPY --from=production-dependencies /src/node_modules node_modules
COPY --from=build /src/packages/contracts/package.json packages/contracts/package.json
COPY --from=build /src/packages/contracts/dist packages/contracts/dist
COPY --from=build /src/packages/pixel-decoder/package.json packages/pixel-decoder/package.json
COPY --from=build /src/packages/pixel-decoder/dist packages/pixel-decoder/dist
COPY --from=build /src/services/drawpile-command-agent/package.json services/drawpile-command-agent/package.json
COPY --from=build /src/services/drawpile-command-agent/dist services/drawpile-command-agent/dist
USER 10001:10001
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "--disable-warning=ExperimentalWarning", "services/drawpile-command-agent/dist/healthcheck.js"]
ENTRYPOINT ["node", "--disable-warning=ExperimentalWarning", "services/drawpile-command-agent/dist/main.js"]
