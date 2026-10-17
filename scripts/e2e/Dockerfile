ARG BROWSER_BASE
FROM ${BROWSER_BASE}
ARG SOURCE_COMMIT
LABEL org.opencontainers.image.revision=${SOURCE_COMMIT} de.topomare.owner=rockdb-live-e2e
WORKDIR /suite
COPY playwright-core/ ./node_modules/playwright-core/
COPY scripts/ ./
RUN chmod 0555 /suite/entrypoint.sh
ENV HOME=/run/private/home
ENV LIBGL_ALWAYS_SOFTWARE=1
ENTRYPOINT ["/suite/entrypoint.sh"]
