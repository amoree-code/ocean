FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install --no-install-recommends -y python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/harness/package.json ./packages/harness/package.json
COPY packages/core/package.json ./packages/core/package.json
COPY packages/connect/package.json ./packages/connect/package.json
COPY packages/brain/package.json ./packages/brain/package.json
COPY packages/context/package.json ./packages/context/package.json
COPY packages/work/package.json ./packages/work/package.json
COPY packages/services/package.json ./packages/services/package.json
RUN mkdir -p scripts packages/harness/scripts packages/core
COPY scripts/prepare-hooks.mjs ./scripts/
RUN corepack enable && pnpm install --frozen-lockfile

COPY . .
# The suite runs at `docker run` (CMD), not at build: CI already runs it in the gate, and running
# it here made the image build the slowest CI job (~3.5 min).
RUN pnpm build

RUN useradd --create-home --shell /usr/sbin/nologin ocean \
  && chown -R ocean:ocean /app
USER ocean

CMD ["pnpm", "test"]
