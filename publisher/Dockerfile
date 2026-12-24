FROM mirror.gcr.io/library/node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214
RUN apt-get update && apt-get install -y --no-install-recommends bubblewrap ca-certificates git \
    && rm -rf /var/lib/apt/lists/* \
    && ln -s /usr/local/bin/node /usr/bin/node \
    && install -d -o node -g node /app \
    && install -d -m 700 -o node -g node /var/lib/njpbs-cms-publisher
WORKDIR /app
COPY --chown=node:node source/package.json source/package-lock.json /app/
COPY --chown=node:node source/functions/package.json /app/functions/
COPY --chown=node:node source/admin/package.json /app/admin/
COPY --chown=node:node source/cms-api/package.json /app/cms-api/
COPY --chown=node:node source/site/package.json source/site/package-lock.json /app/site/
USER node
# Retain the CPU binaries for this Linux image's architecture.
# These packages are most of the image. A fixed time on each file that this step writes keeps
# the layer the same in each release that does not change a package (#2155).
RUN export ONNXRUNTIME_NODE_INSTALL=skip TMPDIR=/app/.tmp start="$(date +%s)" && mkdir "$TMPDIR" \
    && npm ci --ignore-scripts --workspace=functions --include-workspace-root --omit=dev --no-audit --no-fund \
    && npm --prefix site ci --ignore-scripts --omit=dev --no-audit --no-fund \
    && onnx_native=/app/site/node_modules/onnxruntime-node/bin/napi-v6 \
    && onnx_arch="$(node -p 'process.arch')" \
    && test -f "$onnx_native/linux/$onnx_arch/onnxruntime_binding.node" \
    && find "$onnx_native" -mindepth 1 -maxdepth 1 -type d ! -name linux -exec rm -r -- {} + \
    && find "$onnx_native/linux" -mindepth 1 -maxdepth 1 -type d ! -name "$onnx_arch" -exec rm -r -- {} + \
    && rm -r -- "$TMPDIR" /home/node/.npm \
    && find /app /home/node -newermt "@$start" -exec touch -h -d @0 {} +
COPY --chown=node:node source/ /app/
RUN node /app/site/scripts/prepare-public-fonts.mjs \
    && node --import /app/site/node_modules/tsx/dist/loader.mjs /app/site/scripts/prepare-search-model.ts \
    && mkdir -p site/dist site/.astro site/node_modules/.astro site/node_modules/.vite site/node_modules/.vite-temp
ENV NODE_ENV=production ASTRO_TELEMETRY_DISABLED=1 TZ=America/New_York
EXPOSE 8080
CMD ["/usr/bin/node", "--import", "/app/site/node_modules/tsx/dist/loader.mjs", "/app/site/scripts/run-cms-publication-cloud.ts", "--serve"]
