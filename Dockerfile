FROM node:22-slim

WORKDIR /app
RUN corepack enable

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml* ./
RUN pnpm install --frozen-lockfile || pnpm install

COPY . .
RUN pnpm build

ENV HOST=0.0.0.0
ENV PORT=3002
ENV BROWSER_ENGINE=http
ENV EXTERNAL_SINK_ENABLED=false

EXPOSE 3002
CMD ["pnpm", "start"]
