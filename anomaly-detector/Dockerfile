# Build stage — install all dependencies
FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci

# Production stage — only runtime files, no dev deps, no npm
FROM node:20-alpine AS production
# Security: run as non-root user — if exploited, attacker lands as restricted user not root
RUN addgroup -g 1001 -S appgroup && adduser -u 1001 -S appuser -G appgroup
WORKDIR /app
COPY --from=builder /app/node_modules ./node_modules
COPY src/ ./src/
COPY package.json ./
# Remove npm from production image — we only need node to run the script
RUN npm uninstall -g npm
USER appuser
CMD ["node", "src/index.js"]
