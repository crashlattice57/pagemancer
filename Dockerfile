# The admin as a small container, for sites served from a folder on a server (Caddy, nginx, Docker).
#   docker build -t site-admin .
#   docker run -d -p 127.0.0.1:4700:4700 -v /path/to/site:/site -v site-admin-data:/data site-admin
FROM node:22-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-alpine
RUN apk add --no-cache git && git config --system --add safe.directory '*'
COPY --from=build /src/dist/cli.mjs /app/cli.mjs
ENV SITE_ADMIN_DATA_DIR=/data
VOLUME ["/data"]
EXPOSE 4700
ENTRYPOINT ["node", "/app/cli.mjs"]
CMD ["serve", "/site", "--host", "0.0.0.0", "--port", "4700"]
