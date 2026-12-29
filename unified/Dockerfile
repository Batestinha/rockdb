# The release checks the digest-pinned base and its source delta before build.
# Use the retained target only for unchanged companion services.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}
ARG SOURCE_COMMIT
ARG SOURCE_TREE
ARG BASE_IMAGE
LABEL org.opencontainers.image.revision=$SOURCE_COMMIT de.topomare.source.tree=$SOURCE_TREE de.topomare.unified.base=$BASE_IMAGE
# Do not serve retired reader bundles inherited from earlier overlay releases.
USER 0:0
RUN rm -f /usr/share/nginx/unified/assets/reader-*.js /usr/share/nginx/unified/assets/reader-*.css
USER 101:101
# The supplied nginx.conf uses /usr/share/nginx/unified as its document root.
COPY --link --chown=0:0 dist/ /usr/share/nginx/unified/
COPY --link --chown=0:0 --chmod=0444 nginx.conf /etc/nginx/conf.d/default.conf
