FROM node:20-alpine

RUN apk --no-cache add curl

# BuildKit caches this layer by the instruction text. Without the version
# build-arg, :latest keeps the npm release that was current when the layer
# was first built (1.39.0 since 2026-09-26).
ARG TASKFORCE_CONNECTOR_VERSION
RUN test -n "$TASKFORCE_CONNECTOR_VERSION" \
 && yarn global add --ignore-optional "taskforce-connector@${TASKFORCE_CONNECTOR_VERSION}" pm2@5.2.0 \
 && yarn cache clean

CMD pm2-runtime taskforce -- -n "${TASKFORCE_CONNECTION}" --team "${TASKFORCE_TEAM}" `([ "$REDIS_USE_TLS" == "1" ] && echo --tls)`

HEALTHCHECK --interval=30s --timeout=30s \
  --start-period=5s --retries=3 CMD curl -f http://localhost || exit 1

LABEL org.opencontainers.image.source="https://github.com/taskforcesh/taskforce-connector" \
      org.opencontainers.image.version="${TASKFORCE_CONNECTOR_VERSION}"
