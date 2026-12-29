# syntax=docker/dockerfile:1
# ws-service (Rust). Build context: repo root.
# Deps-first: dummy lib/main compile all dependencies into the cache mount,
# then the real source build only recompiles this crate.
FROM rust:1.101.0-bookworm@sha256:6fab2a61fbff416acfa31f0df299e4a6b377d48a7685932f79e1b947ad83b581 AS builder
WORKDIR /src
COPY services/ws-service/Cargo.toml services/ws-service/Cargo.lock ./services/ws-service/
RUN mkdir -p services/ws-service/src \
  && printf '' > services/ws-service/src/lib.rs \
  && printf 'fn main() {}\n' > services/ws-service/src/main.rs
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/services/ws-service/target \
    cargo build --release --manifest-path services/ws-service/Cargo.toml
COPY services/ws-service ./services/ws-service
# COPY preserves host mtimes (older than the dummy files above) — without
# touching, cargo would wrongly keep the dummy binary as "fresh".
RUN find services/ws-service/src -name '*.rs' -exec touch {} +
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/services/ws-service/target \
    cargo build --release --manifest-path services/ws-service/Cargo.toml \
    && cp services/ws-service/target/release/ws-service /tmp/ws-service

FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c
RUN apt-get update \
  && apt-get install -y --no-install-recommends curl ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && useradd -m -u 10001 appuser
COPY --from=builder /tmp/ws-service /usr/local/bin/ws-service
USER appuser
EXPOSE 4200
HEALTHCHECK --interval=15s --timeout=5s --retries=3 \
  CMD curl -f http://127.0.0.1:4200/healthz || exit 1
CMD ["ws-service"]
