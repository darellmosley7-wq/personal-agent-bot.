FROM oven/bun:1
WORKDIR /app
# 0 keeps the image small enough for Render's free 512 MB instance.
# 1 installs Chromium for the browser tools. See Dockerfile.browser.
ARG INSTALL_BROWSER=0

COPY package.json bun.lock ./
COPY vendor ./vendor
RUN bun install --frozen-lockfile

COPY . .
RUN bun run build && mkdir -p /app/data

# Chromium is optional. Leave this off on the free tier. Turn it on with
# `--build-arg INSTALL_BROWSER=1` or `docker build -f Dockerfile.browser`
# on a paid Render plan or a Docker/VPS host that has about 2 GB of RAM.
RUN if [ "$INSTALL_BROWSER" = "1" ]; then \
      apt-get update && \
      bun add playwright@1.49.1 && \
      PLAYWRIGHT_BROWSERS_PATH=/ms-playwright bunx playwright install --with-deps chromium && \
      rm -rf /var/lib/apt/lists/* && \
      mkdir -p /ms-playwright && \
      chown -R bun:bun /ms-playwright /app; \
    else \
      mkdir -p /ms-playwright && chown -R bun:bun /ms-playwright /app; \
    fi

USER bun
ENV NODE_ENV=production
ENV PORT=4721
ENV DATA_DIR=/app/data
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
ENV BROWSER_ENABLED=false

EXPOSE 4721
VOLUME ["/app/data"]
CMD ["bun", "run", "start"]
