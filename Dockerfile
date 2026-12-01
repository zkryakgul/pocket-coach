# Stage 1: Build mobile-first React SPA
FROM node:24-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY index.html vite.config.js ./
COPY shared ./shared
COPY public ./public
COPY src ./src
RUN npm run build

# Stage 2: Ultra-lightweight GCP Cloud Run Serverless runtime (uses built-in node:sqlite)
FROM node:24-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080
ENV DB_PATH=/data/fitness.sqlite
# DELETE mode guarantees single-file integrity on Cloud Run GCS FUSE volume mounts
ENV SQLITE_JOURNAL_MODE=DELETE

RUN mkdir -p /data && chown -R node:node /data /app

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --chown=node:node server ./server
COPY --chown=node:node shared ./shared
COPY --chown=node:node public ./public
COPY --chown=node:node --from=builder /app/dist ./dist

USER node
EXPOSE 8080

CMD ["node", "server/index.js"]
