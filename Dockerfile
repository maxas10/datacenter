# Official Bun image — bun:sqlite and Bun.password are built in, so the only
# thing to install is this project's own dependencies.
FROM oven/bun:1 AS base
WORKDIR /app

# Dependencies are cached separately from source so code edits do not reinstall.
FROM base AS deps
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

FROM base AS runtime
ENV NODE_ENV=production
# The archive lives on a mounted volume, not in the image layer.
ENV DB_PATH=/data/app.db

COPY --from=deps /app/node_modules ./node_modules
COPY package.json bun.lock bunfig.toml tsconfig.json ./
COPY src ./src
COPY scripts ./scripts

# `bun` is a non-root user provided by the base image. It needs to own /data
# so SQLite can create the database and its WAL sidecars.
RUN mkdir -p /data && chown -R bun:bun /data /app
USER bun

EXPOSE 3000

# Unauthenticated, side-effect-free, and always 200 once the server is up.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:3000/api/me').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["bun", "src/index.ts"]
