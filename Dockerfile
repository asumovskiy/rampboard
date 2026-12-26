FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS ui
WORKDIR /src
COPY package*.json ./
RUN npm ci --no-fund --no-audit
COPY index.html tsconfig.json vite.config.ts ./
COPY web web
COPY public public
COPY sql sql
RUN npm run build

FROM golang:1.27-bookworm@sha256:d545147393d9f53226bb60624f0f53a6173493c9d3eb456ec800e15b9152036e AS api
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY *.go ./
COPY sql sql
COPY --from=ui /src/dist dist
RUN CGO_ENABLED=0 go build -trimpath -tags bundled -o /rampboard .

FROM scratch
COPY --from=api /rampboard /rampboard
USER 65532:65532
EXPOSE 8844
ENTRYPOINT ["/rampboard", "-listen", "0.0.0.0:8844"]
