# Q-LX controller, Rust build: a static binary on Alpine with the web pages and station files.
#   docker build -t qlx .
#   docker run --rm --network host -e LX_STATION=kgo -v qlx-data:/data qlx
# Dockerfile.node builds the Node version instead. See docker-compose.yml and "Docker" in README.md.

FROM rust:1-alpine AS build
RUN apk add --no-cache musl-dev
WORKDIR /build
COPY rust/Cargo.toml rust/Cargo.lock ./
# Fetch and compile the dependencies once, so a code change only rebuilds the controller itself
RUN mkdir src && echo 'fn main() {}' > src/main.rs && echo '' > src/lib.rs && cargo build --release && rm -rf src
COPY rust/src ./src
RUN touch src/main.rs src/lib.rs && cargo build --release && strip target/release/studio-lx

FROM alpine:3.20
WORKDIR /app
COPY --from=build /build/target/release/studio-lx /usr/local/bin/studio-lx
COPY public ./public
COPY config ./config
COPY stations ./stations
# served as /engine.js for visualizers that run the engine in the browser
COPY src/engine.js ./src/engine.js

# Saved looks, rig edits, state and the event log live in /data/<station>, outside the image.
RUN adduser -D -H -u 1000 qlx && mkdir -p /data && chown qlx:qlx /data
VOLUME /data

ENV LX_ROOT=/app \
    LX_STATION=kgo \
    LX_ARGS=""

# HTTP + panels only. Launch builds its compose from EXPOSE and takes the HTTP port from it, so list 8080 alone.
# RossTalk TCP 7788, contact closures UDP 7789 and sACN UDP 5568 need --network host (see docker-compose.yml).
EXPOSE 8080

USER qlx
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- "http://localhost:${LX_PORT:-8080}/api/health" >/dev/null || exit 1

# LX_ARGS passes any other server option, for example "--sim", "--node=B --peer=http://10.0.0.12:8080" or "--port=8091".
CMD ["sh", "-c", "exec studio-lx --data=/data/${LX_STATION} ${LX_PORT:+--port=$LX_PORT} ${LX_ARGS}"]
