# Kernel-Kunden (U-s1): Build aus dem Repo-Root (context: ../../..). CLIENT = Ordner des Kunden (clients/<slug>).
# Ziele: `statisch` (Caddy mit dem Static Export, keine API), `web-kernel` (Caddy mit Export/App und Proxy) und `kernel` (Node-Kernel mit Postgres).
# Auslieferung "kernel" und "app" bauen dieselben Ziele; bei "app" besteht der Export nur aus der App-Hülle.
FROM node:26.15.0-alpine3.25 AS build
WORKDIR /repo
COPY . .
RUN npm ci --no-audit --no-fund --ignore-scripts
ARG CLIENT=clients/pizzeria
# PUBLIC_URL (https) → robots.txt mit Sitemap, sitemap.xml, Canonical und og:image beim Export
ARG PUBLIC_URL=
# --caddy: Pfade der App-Seiten für Caddy (aus den aktiven Modulen, Ziel web-kernel)
RUN npm run build:packages && npm run build -w module && mkdir -p /caddy \
 && node bin/kernel-export.mjs --tenant "$CLIENT/tenant.json" --aus /export --caddy /caddy/app-pfade.caddy ${PUBLIC_URL:+--url "$PUBLIC_URL"}

FROM caddy:2.11.9-alpine AS statisch
COPY packages/betrieb/kernel/Caddyfile /etc/caddy/Caddyfile
COPY packages/betrieb/kernel/sicher.caddy /etc/caddy/sicher.caddy
COPY --from=build /export /srv

# Ziel `web-kernel`: Caddy mit Export und Reverse-Proxy zum Kernel (auslieferung "kernel")
FROM caddy:2.11.9-alpine AS web-kernel
COPY packages/betrieb/kernel/Caddyfile.kernel /etc/caddy/Caddyfile
COPY packages/betrieb/kernel/sicher.caddy /etc/caddy/sicher.caddy
COPY --from=build /caddy/app-pfade.caddy /etc/caddy/app-pfade.caddy
COPY --from=build /export /srv

# Ziel `kernel`: hier läuft nur der Kernel, der Export liegt im Caddy-Container
FROM node:26.15.0-alpine3.25 AS kernel
ARG CLIENT=clients/pizzeria
ENV NODE_ENV=production
WORKDIR /repo
COPY --from=build /repo/node_modules ./node_modules
COPY --from=build /repo/package.json ./package.json
COPY --from=build /repo/bin ./bin
COPY --from=build /repo/packages ./packages
COPY --from=build /repo/module ./module
COPY --from=build /repo/$CLIENT/tenant.json ./$CLIENT/tenant.json
ENV TENANT=/repo/$CLIENT/tenant.json
# Medien (Modul medien, tenant.json speicher.pfad "daten/medien" relativ zum Arbeitsverzeichnis) liegen auf einem Volume
# Kunden mit `speicher.pfad "clients/<slug>/daten/medien"` (U-app, App ohne Export): dieser Ordner liegt ebenfalls auf einem Volume
RUN mkdir -p /repo/daten "/repo/$CLIENT/daten" && chown node:node /repo/daten "/repo/$CLIENT/daten"
USER node
EXPOSE 8790
HEALTHCHECK --interval=5s --timeout=3s --retries=20 CMD wget -qO- http://127.0.0.1:8790/api/kernel/ui >/dev/null || exit 1
CMD ["sh", "-c", "exec node bin/kernel-start.mjs --tenant \"$TENANT\" --host 0.0.0.0"]
