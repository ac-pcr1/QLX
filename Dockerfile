# Q-LX controller (Node build). No npm dependencies: the image is Node plus this repo's code and station files.
#   docker build -t qlx .
#   docker run --rm --network host -e LX_STATION=kgo -v qlx-data:/data qlx
# See docker-compose.yml and "Docker" in README.md for networking (sACN is multicast) and the two-copy setup.
FROM node:22-alpine

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY config ./config
COPY stations ./stations

# Saved looks, rig edits, state and the event log live in /data/<station>, outside the image.
RUN mkdir -p /data && chown node:node /data
VOLUME /data

ENV NODE_ENV=production \
    LX_STATION=kgo \
    LX_ARGS=""

# HTTP + panels, RossTalk TCP, contact closures UDP, sACN UDP (multicast out; in when listening for other consoles)
EXPOSE 8080 7788 7789/udp 5568/udp

USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${LX_PORT:-8080}/api/health" >/dev/null || exit 1

# LX_ARGS passes any other server option, for example "--sim", "--node=B --peer=http://10.0.0.12:8080" or "--port=8091".
CMD ["sh", "-c", "exec node src/server.js --data=/data/${LX_STATION} ${LX_PORT:+--port=$LX_PORT} ${LX_ARGS}"]
