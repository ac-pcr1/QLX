# QLX look engine (milestone 4): the look server and its panel, on Node. This is what Launch deploys.
#   docker build -t qlx .
#   docker run --rm -p 8080:8080 -e LX_STATION=kgo -v qlx-data:/data qlx
# The first start imports stations/<LX_STATION>/station.json into /data/<LX_STATION>/show.qlx.json; after that the
# show, its live state, the trigger log and the Setup PIN hash live in that folder, so a redeploy keeps them.
# To import again from station.json, delete /data/<station>/show.qlx.json and restart.
# Multi-stage also builds native/qlx-profile (read-only fixture-mode CLI) and native/qlx-patch
# (Patch review/apply CLI) into /usr/local/bin; the Node look server remains the entrypoint.
# The Dec 5 cue-list controller is Dockerfile.dec5 / Dockerfile.node — not this image.

# Pinned Rust Alpine builder for native CLIs (release --locked). Not studio-lx / Dockerfile.dec5.
FROM rust:1.83.0-alpine AS native-build
RUN apk add --no-cache musl-dev
WORKDIR /build
COPY native/Cargo.toml native/Cargo.lock ./
# Fetch and compile crate dependencies once so a source change only rebuilds qlx-native.
RUN mkdir -p src/bin \
 && printf 'fn main() {}\n' > src/main.rs \
 && printf 'fn main() {}\n' > src/bin/qlx-patch.rs \
 && printf '\n' > src/lib.rs \
 && cargo build --release --locked --bin qlx-profile --bin qlx-patch \
 && rm -rf src
COPY native/src ./src
RUN touch src/main.rs src/lib.rs src/bin/qlx-patch.rs \
 && cargo build --release --locked --bin qlx-profile --bin qlx-patch \
 && strip target/release/qlx-profile target/release/qlx-patch

FROM node:22-alpine

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY config ./config
COPY stations ./stations
COPY examples ./examples
COPY --from=native-build /build/target/release/qlx-profile /usr/local/bin/qlx-profile
COPY --from=native-build /build/target/release/qlx-patch /usr/local/bin/qlx-patch

# The server needs node alone (no npm dependencies), so the package managers that ship in the base image go: npm
# bundles packages the Launch Trivy scan fails on (cross-spawn, CVE-2026-137199), and nothing here runs them.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
 && mkdir -p /data && chown node:node /data
VOLUME /data

# The commit and build date shown on ABOUT (no git checkout inside the image): --build-arg QLX_COMMIT=... QLX_BUILD_DATE=...
ARG QLX_COMMIT=
ARG QLX_BUILD_DATE=
ENV QLX_COMMIT=$QLX_COMMIT QLX_BUILD_DATE=$QLX_BUILD_DATE

# QLX_SETUP_PIN: set it (in Launch's environment) to fix the Setup PIN; leave it unset and the first unlock sets one.
ENV NODE_ENV=production \
    LX_STATION=kgo \
    LX_ARGS=""

# HTTP + panel only. Launch builds its compose from EXPOSE and takes the HTTP port from it, so list 8080 alone.
# RossTalk TCP 7788, closures UDP 7789, OSC UDP 8000 and sACN UDP 5568 need --network host (see docker-compose.yml).
# The server listens on every address, IPv6 localhost included, as Launch needs.
EXPOSE 8080

USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- "http://localhost:${LX_PORT:-8080}/api/health" >/dev/null || exit 1

# LX_ARGS passes any other look server option, for example "--no-sacn", "--unicast=10.0.0.50" or "--setup-timeout=60".
CMD ["sh", "-c", "exec node src/look/server.js --data=/data/${LX_STATION} --port=${LX_PORT:-8080} ${LX_ARGS}"]
