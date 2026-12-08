FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
# npm install refreshes the lockfile when Firebase Admin dependencies change.
RUN npm install --no-audit --no-fund
COPY tsconfig.json ./
COPY src/ ./src/
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY --from=builder /app/dist ./dist
COPY public ./public
RUN mkdir -p /app/data
EXPOSE 8080
CMD ["node", "dist/index.js"]
