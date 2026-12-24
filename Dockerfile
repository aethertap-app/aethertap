# syntax=docker/dockerfile:1
# One image serving the API and the interface, for amd64 and arm64. The interface and the server
# are built on the build machine's own platform; the server is cross-compiled for the target, so
# no stage compiles under emulation.

# The sources and the compiler, for the printing code the browser downloads and for the server.
FROM --platform=$BUILDPLATFORM rust:1.100.0-slim-trixie@sha256:3b199fd6db7d709274df56565b8f4003f9e30d7bfcff9d53148c86053b7855e2 AS sources
WORKDIR /src
COPY rust-toolchain.toml Cargo.toml Cargo.lock ./
COPY .cargo .cargo
COPY .sqlx .sqlx
COPY print print
COPY server server

FROM sources AS print-code
RUN rustup target add wasm32-unknown-unknown \
    && cargo build --locked --profile wasm --target wasm32-unknown-unknown -p aethertap-print-wasm

FROM --platform=$BUILDPLATFORM node:26.13.1-trixie-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5 AS web
WORKDIR /src/web
RUN npm install --global pnpm@12.23.0
COPY web/package.json web/pnpm-lock.yaml web/.npmrc web/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY web/ ./
# The interface reads the attributions list from the repository's root, one level above web/.
COPY ATTRIBUTIONS.md /src/ATTRIBUTIONS.md
COPY --from=print-code /src/target/wasm32-unknown-unknown/wasm/aethertap_print_wasm.wasm /src/print.wasm
RUN PRINT_WASM=/src/print.wasm pnpm exec vite build

FROM sources AS server
ARG TARGETARCH
RUN case "$TARGETARCH" in \
      amd64) echo x86_64-unknown-linux-gnu > /triple ;; \
      arm64) echo aarch64-unknown-linux-gnu > /triple \
             && apt-get update \
             && apt-get install --yes --no-install-recommends gcc-aarch64-linux-gnu libc6-dev-arm64-cross \
             && rm -rf /var/lib/apt/lists/* ;; \
      *) echo "unsupported architecture $TARGETARCH" >&2 && exit 1 ;; \
    esac
ENV CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER=aarch64-linux-gnu-gcc \
    CC_aarch64_unknown_linux_gnu=aarch64-linux-gnu-gcc
RUN rustup target add "$(cat /triple)"
COPY --from=web /src/web/dist web/dist
RUN triple="$(cat /triple)" \
    && cargo build --release --locked --target "$triple" -p aethertap \
    && cp "target/$triple/release/aethertap" /aethertap
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
# The HTTP client checks Scryfall and MPC Autofill against the system root certificates.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN mkdir /data \
    && chmod 700 /data
COPY --from=server /aethertap /usr/local/lib/aethertap
# The script in bin is the aethertap command: it gives /data to PUID:PGID, then runs the binary in lib as that user.
COPY --chmod=755 docker/aethertap.sh /usr/local/bin/aethertap
VOLUME /data
EXPOSE 8380
ENTRYPOINT ["aethertap"]
CMD ["serve", "--data", "/data", "--port", "8380"]
