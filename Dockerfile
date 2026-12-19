# Full-stack image: the Express server serves both the built SPA (dist/)
# and the /api routes, so the app works end to end on the preview link.
FROM node:22-slim

WORKDIR /app

# Install with devDependencies first: vite and esbuild build the bundle below.
COPY package.json package-lock.json ./
RUN npm install --no-audit --no-fund

COPY . .
RUN npm run build

ENV NODE_ENV=production
ENV PORT=8080
EXPOSE 8080

CMD ["node", "index.server.js"]
