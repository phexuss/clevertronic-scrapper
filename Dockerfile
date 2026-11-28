FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    STATE_FILE=/app/data/state.json \
    PROFILE_DIR=/app/data/profile

WORKDIR /app

COPY package.json package-lock.json ./
RUN apt-get update \
    && apt-get install -y --no-install-recommends xvfb x11vnc novnc \
    && rm -rf /var/lib/apt/lists/*

RUN npm ci --omit=dev \
    && npx playwright install --with-deps chromium

COPY --chown=node:node . .
COPY --chown=node:node docker-entrypoint.sh /app/docker-entrypoint.sh
RUN mkdir -p /app/data \
    && chown -R node:node /app /ms-playwright \
    && chmod 0755 /app/docker-entrypoint.sh

USER node

EXPOSE 6080
ENTRYPOINT ["/app/docker-entrypoint.sh"]
CMD ["--watch=60"]