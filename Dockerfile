FROM oven/bun:1
WORKDIR /app

COPY package.json bun.lock ./
COPY vendor ./vendor
RUN bun install --frozen-lockfile

COPY . .
RUN bun run build \
  && mkdir -p /app/data \
  && chown -R bun:bun /app

USER bun
ENV NODE_ENV=production
ENV PORT=4721
ENV DATA_DIR=/app/data

EXPOSE 4721
VOLUME ["/app/data"]
CMD ["bun", "run", "start"]
