# syntax=docker/dockerfile:1.7@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e

ARG TOPOMARE_NODE_BUILD_IMAGE
ARG TOPOMARE_NGINX_BASE_IMAGE

FROM ${TOPOMARE_NODE_BUILD_IMAGE} AS build
WORKDIR /src

ARG VITE_DRAWPILE_EXTAUTH_GROUP
ARG VITE_ROCKDEV_MERGIN_URL
ARG VITE_ROCKDEV_DRAWPILE_CLIENT_URL
ARG VITE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE
ARG VITE_ROCKDEV_MAP_TILE_URL_TEMPLATE
ARG VITE_ROCKDEV_MAP_TILE_ATTRIBUTION
ENV VITE_DRAWPILE_EXTAUTH_GROUP=${VITE_DRAWPILE_EXTAUTH_GROUP} \
    VITE_ROCKDEV_MERGIN_URL=${VITE_ROCKDEV_MERGIN_URL} \
    VITE_ROCKDEV_DRAWPILE_CLIENT_URL=${VITE_ROCKDEV_DRAWPILE_CLIENT_URL} \
    VITE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE=${VITE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE} \
    VITE_ROCKDEV_MAP_TILE_URL_TEMPLATE=${VITE_ROCKDEV_MAP_TILE_URL_TEMPLATE} \
    VITE_ROCKDEV_MAP_TILE_ATTRIBUTION=${VITE_ROCKDEV_MAP_TILE_ATTRIBUTION}

COPY package.json package-lock.json ./
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/migration-tools/package.json packages/migration-tools/package.json
COPY packages/pixel-decoder/package.json packages/pixel-decoder/package.json
COPY packages/web-ui/package.json packages/web-ui/package.json
COPY services/api/package.json services/api/package.json
COPY services/media-gateway/package.json services/media-gateway/package.json
COPY services/media-retention-worker/package.json services/media-retention-worker/package.json
COPY services/mergin-attachment-worker/package.json services/mergin-attachment-worker/package.json
COPY apps/hub-web/package.json apps/hub-web/package.json
COPY apps/catalog-web/package.json apps/catalog-web/package.json
COPY apps/rockdev-web/package.json apps/rockdev-web/package.json
RUN npm ci

COPY tsconfig.base.json ./
COPY packages packages
COPY services services
COPY apps apps
COPY db db
COPY scripts scripts
COPY ops/application-registry ops/application-registry
COPY ops/keycloak ops/keycloak
RUN npm run build

FROM ${TOPOMARE_NODE_BUILD_IMAGE} AS api-dependencies
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/migration-tools/package.json packages/migration-tools/package.json
COPY packages/pixel-decoder/package.json packages/pixel-decoder/package.json
COPY packages/web-ui/package.json packages/web-ui/package.json
COPY services/api/package.json services/api/package.json
COPY services/media-gateway/package.json services/media-gateway/package.json
COPY services/media-retention-worker/package.json services/media-retention-worker/package.json
COPY services/mergin-attachment-worker/package.json services/mergin-attachment-worker/package.json
COPY apps/hub-web/package.json apps/hub-web/package.json
COPY apps/catalog-web/package.json apps/catalog-web/package.json
COPY apps/rockdev-web/package.json apps/rockdev-web/package.json
RUN npm ci --omit=dev --workspace @topomare/api --include-workspace-root=false

FROM ${TOPOMARE_NODE_BUILD_IMAGE} AS media-gateway-dependencies
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/migration-tools/package.json packages/migration-tools/package.json
COPY packages/pixel-decoder/package.json packages/pixel-decoder/package.json
COPY packages/web-ui/package.json packages/web-ui/package.json
COPY services/api/package.json services/api/package.json
COPY services/media-gateway/package.json services/media-gateway/package.json
COPY services/media-retention-worker/package.json services/media-retention-worker/package.json
COPY services/mergin-attachment-worker/package.json services/mergin-attachment-worker/package.json
COPY apps/hub-web/package.json apps/hub-web/package.json
COPY apps/catalog-web/package.json apps/catalog-web/package.json
COPY apps/rockdev-web/package.json apps/rockdev-web/package.json
RUN npm ci --omit=dev --workspace @topomare/media-gateway --include-workspace-root=false

FROM ${TOPOMARE_NODE_BUILD_IMAGE} AS media-retention-worker-dependencies
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/migration-tools/package.json packages/migration-tools/package.json
COPY packages/pixel-decoder/package.json packages/pixel-decoder/package.json
COPY packages/web-ui/package.json packages/web-ui/package.json
COPY services/api/package.json services/api/package.json
COPY services/media-gateway/package.json services/media-gateway/package.json
COPY services/media-retention-worker/package.json services/media-retention-worker/package.json
COPY services/mergin-attachment-worker/package.json services/mergin-attachment-worker/package.json
COPY apps/hub-web/package.json apps/hub-web/package.json
COPY apps/catalog-web/package.json apps/catalog-web/package.json
COPY apps/rockdev-web/package.json apps/rockdev-web/package.json
RUN npm ci --omit=dev --workspace @topomare/media-retention-worker --include-workspace-root=false

FROM ${TOPOMARE_NODE_BUILD_IMAGE} AS api
WORKDIR /app
ENV NODE_ENV=production
COPY --from=api-dependencies /src/node_modules node_modules
COPY --from=build /src/packages/contracts/package.json packages/contracts/package.json
COPY --from=build /src/packages/contracts/dist packages/contracts/dist
COPY --from=build /src/packages/pixel-decoder/package.json packages/pixel-decoder/package.json
COPY --from=build /src/packages/pixel-decoder/dist packages/pixel-decoder/dist
COPY --from=build /src/services/mergin-attachment-worker/package.json services/mergin-attachment-worker/package.json
COPY --from=build /src/services/mergin-attachment-worker/dist services/mergin-attachment-worker/dist
COPY --from=build /src/services/api/package.json services/api/package.json
COPY --from=build /src/services/api/dist services/api/dist
USER 10001:10001
CMD ["node", "services/api/dist/main.js"]

FROM ${TOPOMARE_NODE_BUILD_IMAGE} AS media-gateway
WORKDIR /app
ENV NODE_ENV=production
COPY --from=media-gateway-dependencies /src/node_modules node_modules
COPY --from=build /src/packages/contracts/package.json packages/contracts/package.json
COPY --from=build /src/packages/contracts/dist packages/contracts/dist
COPY --from=build /src/packages/pixel-decoder/package.json packages/pixel-decoder/package.json
COPY --from=build /src/packages/pixel-decoder/dist packages/pixel-decoder/dist
COPY --from=build /src/services/media-gateway/package.json services/media-gateway/package.json
COPY --from=build /src/services/media-gateway/dist services/media-gateway/dist
USER 10002:10002
CMD ["node", "services/media-gateway/dist/main.js"]

FROM ${TOPOMARE_NODE_BUILD_IMAGE} AS media-retention-worker
WORKDIR /app
ENV NODE_ENV=production
COPY --from=media-retention-worker-dependencies /src/node_modules node_modules
COPY --from=build /src/packages/contracts/package.json packages/contracts/package.json
COPY --from=build /src/packages/contracts/dist packages/contracts/dist
COPY --from=build /src/services/media-retention-worker/package.json services/media-retention-worker/package.json
COPY --from=build /src/services/media-retention-worker/dist services/media-retention-worker/dist
USER 10003:10003
CMD ["node", "services/media-retention-worker/dist/main.js"]

FROM ${TOPOMARE_NODE_BUILD_IMAGE} AS operator
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /src/package.json /src/package-lock.json ./
COPY --from=build /src/node_modules node_modules
COPY --from=build /src/packages packages
COPY --from=build /src/services services
COPY --from=build /src/db db
COPY --from=build /src/scripts scripts
COPY --from=build /src/ops/application-registry ops/application-registry
COPY --from=build /src/ops/keycloak ops/keycloak
USER 10001:10001

FROM ${TOPOMARE_NGINX_BASE_IMAGE} AS web-base
COPY ops/platform-runtime/nginx.conf /etc/nginx/conf.d/default.conf
USER 101:101

FROM web-base AS hub-web
COPY --from=build /src/apps/hub-web/dist /usr/share/nginx/html

FROM web-base AS catalog-web
COPY --from=build /src/apps/catalog-web/dist /usr/share/nginx/html

FROM web-base AS rockdev-web
COPY --from=build /src/apps/rockdev-web/dist /usr/share/nginx/html
