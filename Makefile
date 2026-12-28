IMAGE_TAG ?= $(shell git rev-parse --short HEAD 2>/dev/null || echo dev)

.PHONY: up down bootstrap check node-check rust-check smoke dev preflight deploy deploy-down

up:
	docker compose up -d

down:
	docker compose down

bootstrap:
	./scripts/bootstrap-db.sh

node-check:
	pnpm run check

rust-check:
	cargo test --manifest-path services/job-queue/Cargo.toml
	cargo test --manifest-path services/ws-service/Cargo.toml

check: node-check rust-check

smoke:
	node scripts/smoke.mjs

dev:
	node scripts/dev.mjs

preflight:
	./scripts/preflight.sh

deploy:
	IMAGE_TAG=$(IMAGE_TAG) docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build

deploy-down:
	docker compose -f docker-compose.yml -f docker-compose.prod.yml down
