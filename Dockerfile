# The production image: the API server, serving the built web app. See docs/DEPLOYMENT.md.
#
#   podman build -t rawtisserie .
#   podman run -p 4000:4000 -v rawtisserie-data:/data -e DATABASE_URL=… rawtisserie

ARG NODE_VERSION=26

# The pixel pipeline as WebAssembly (packages/pipeline/wasm). Its output doesn't depend
# on the platform, so it's built on the build machine's.
FROM --platform=$BUILDPLATFORM docker.io/library/rust:1-slim AS wasm
# Must match the wasm-bindgen crate version in Cargo.toml.
ARG WASM_BINDGEN_VERSION=0.2.129
RUN apt-get update && apt-get install -y --no-install-recommends curl \
  && rm -rf /var/lib/apt/lists/*
RUN rustup target add wasm32-unknown-unknown \
  && dir="wasm-bindgen-$WASM_BINDGEN_VERSION-$(uname -m)-unknown-linux-musl" \
  && curl -fsSL --proto '=https' "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/$WASM_BINDGEN_VERSION/$dir.tar.gz" \
    | tar xz --strip-components=1 -C /usr/local/bin "$dir/wasm-bindgen"
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY .cargo .cargo
COPY crates crates
COPY scripts/build-wasm.sh scripts/
RUN --mount=type=cache,target=/usr/local/cargo/registry \
  --mount=type=cache,target=/src/target \
  ./scripts/build-wasm.sh

# Raw denoise models (models/denoise), pinned by hash: ~100 MB, fetched once per change
# of the script.
FROM --platform=$BUILDPLATFORM docker.io/library/debian:stable-slim AS denoise-models
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY scripts/fetch-denoise-models.sh scripts/
# Fixed times, so the layer is the same whenever this stage is built again.
RUN ./scripts/fetch-denoise-models.sh models/denoise \
  && find models -exec touch -h -d @0 {} +

# The model behind search by description (models/embeddings, roadmap 8.16), pinned by
# revision and hash: ~0.9 GB, fetched once per change of the script.
FROM --platform=$BUILDPLATFORM docker.io/library/debian:stable-slim AS embedding-models
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY scripts/fetch-embedding-models.sh scripts/
RUN ./scripts/fetch-embedding-models.sh models/embeddings \
  && find models -exec touch -h -d @0 {} +

# The model behind masks' depth ranges (models/depth, roadmap 4.23), pinned by hash:
# ~100 MB, fetched once per change of the script.
FROM --platform=$BUILDPLATFORM docker.io/library/debian:stable-slim AS depth-models
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY scripts/fetch-depth-models.sh scripts/
RUN ./scripts/fetch-depth-models.sh models/depth \
  && find models -exec touch -h -d @0 {} +

# The model behind masks' sky parts (models/sky, roadmap 4.23), pinned by revision and
# hash: ~180 MB from Hugging Face, fetched once per change of the script.
FROM --platform=$BUILDPLATFORM docker.io/library/debian:stable-slim AS sky-models
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY scripts/fetch-sky-models.sh scripts/
RUN ./scripts/fetch-sky-models.sh models/sky \
  && find models -exec touch -h -d @0 {} +

# The web app (apps/web/dist).
FROM --platform=$BUILDPLATFORM docker.io/library/node:${NODE_VERSION}-slim AS web
WORKDIR /src
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/api/package.json packages/api/
COPY packages/pipeline/package.json packages/pipeline/
RUN --mount=type=cache,target=/root/.npm npm ci
COPY tsconfig.base.json ./
COPY packages/api packages/api
COPY packages/pipeline packages/pipeline
COPY --from=wasm /src/packages/pipeline/wasm packages/pipeline/wasm
COPY apps/web apps/web
RUN npm run build -w @rawtisserie/web

# The server: TypeScript run directly by Node, with production dependencies only.
FROM docker.io/library/node:${NODE_VERSION}-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4000 STORAGE_DIR=/data
WORKDIR /app
# The models first (~1.4 GB): they change least, and a layer is shared between images
# only if every layer below it is too, so here each deploy doesn't store them again.
COPY --from=denoise-models /src/models/denoise models/denoise
COPY --from=embedding-models /src/models/embeddings models/embeddings
COPY --from=depth-models /src/models/depth models/depth
COPY --from=sky-models /src/models/sky models/sky
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/api/package.json packages/api/
COPY packages/pipeline/package.json packages/pipeline/
# onnxruntime-node ships its library for every platform: Linux's only (~230 MB less).
# No install scripts: the only one is onnxruntime-node's, which downloads CUDA's libraries
# (the server runs on the CPU); check-image.ts below runs it and sharp all the same.
RUN --mount=type=cache,target=/root/.npm \
  npm ci --omit=dev --ignore-scripts -w @rawtisserie/server \
  && rm -rf node_modules/onnxruntime-node/bin/napi-v*/darwin node_modules/onnxruntime-node/bin/napi-v*/win32
# The whole package (its data: LUTs, lensfun's database…), not a list of its folders: one
# added later comes with it. Its wasm is built above (left out by .dockerignore).
COPY packages/pipeline packages/pipeline
COPY --from=wasm /src/packages/pipeline/wasm packages/pipeline/wasm
# The API's shapes, and the few values the server imports with them (`COLOR_LABELS`).
COPY packages/api packages/api
COPY apps/server/migrations apps/server/migrations
COPY apps/server/src apps/server/src
COPY --from=web /src/apps/web/dist apps/web/dist
# What the server reads at runtime, read the way it does (render included): an image
# missing one of its files fails to build here, not in production.
RUN node apps/server/src/scripts/check-image.ts
RUN mkdir /data && chown node:node /data
# The machine's side of this build (compose file, Caddyfile, backup and monitor, the deploy
# script): deploy.sh installs it from the image it deploys. Late: it changes more often
# than the layers above, and it's small.
COPY deploy deploy
USER node
# The commit it's built from (CI passes it, `--build-arg REVISION=…`): renders that failed
# are tried again by each new build. Without it, each start counts as a new one. Last, so
# a new commit doesn't rebuild the layers above.
ARG REVISION=
ENV RAWTISSERIE_REVISION=$REVISION
VOLUME /data
EXPOSE 4000
CMD ["node", "apps/server/src/index.ts"]
