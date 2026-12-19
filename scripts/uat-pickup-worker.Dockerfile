FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY src ./src
COPY scripts/uat-pickup-rehearsal.mjs ./scripts/
USER node
ENTRYPOINT ["node", "--no-warnings", "scripts/uat-pickup-rehearsal.mjs"]
