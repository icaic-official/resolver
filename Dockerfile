# Headless video render of the resolver (scripts/record-video.js), on Linux, where Chrome draws
# frame by frame on virtual time. Built and run by `make video` (scripts/record-video-docker.sh).
FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg chromium-headless-shell ca-certificates \
 && rm -rf /var/lib/apt/lists/*
ENV CHROME=/usr/bin/chromium-headless-shell
WORKDIR /app
COPY package.json server.js ./
COPY public ./public
COPY scripts ./scripts
ENTRYPOINT ["node", "scripts/record-video.js"]
