FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    STATE_FILE=/app/data/state.json \
    PROFILE_DIR=/app/data/profile

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
    && npx playwright install --with-deps chromium

COPY --chown=node:node . .
RUN mkdir -p /app/data \
    && chown -R node:node /app /ms-playwright

USER node

ENTRYPOINT ["node", "clevertronic-tg.mjs"]
CMD ["--headless", "--watch=60"]
