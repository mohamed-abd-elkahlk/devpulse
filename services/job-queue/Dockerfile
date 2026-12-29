# syntax=docker/dockerfile:1
# job-queue (Rust). Build context: repo root.
# The `jobs` table SQL migration is applied by the one-shot `migrate-jobs`
# compose service (schema owned by job-queue, CONTRACTS §3).
FROM rust:1.101.0-bookworm@sha256:6fab2a61fbff416acfa31f0df299e4a6b377d48a7685932f79e1b947ad83b581 AS builder
WORKDIR /src
COPY services/job-queue/Cargo.toml services/job-queue/Cargo.lock ./services/job-queue/
RUN mkdir -p services/job-queue/src \
  && printf '' > services/job-queue/src/lib.rs \
  && printf 'fn main() {}\n' > services/job-queue/src/main.rs
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/services/job-queue/target \
    cargo build --release --manifest-path services/job-queue/Cargo.toml
COPY services/job-queue ./services/job-queue
# COPY preserves host mtimes (older than the dummy files above) — without
# touching, cargo would wrongly keep the dummy binary as "fresh".
RUN find services/job-queue/src -name '*.rs' -exec touch {} +
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/services/job-queue/target \
    cargo build --release --manifest-path services/job-queue/Cargo.toml \
    && cp services/job-queue/target/release/job-queue /tmp/job-queue

FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c
RUN apt-get update \
  && apt-get install -y --no-install-recommends curl ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && useradd -m -u 10001 appuser
COPY --from=builder /tmp/job-queue /usr/local/bin/job-queue
USER appuser
EXPOSE 4100
HEALTHCHECK --interval=15s --timeout=5s --retries=3 \
  CMD curl -f http://127.0.0.1:4100/healthz || exit 1
CMD ["job-queue"]
