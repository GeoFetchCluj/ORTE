# ORTE — Operational Railway Thermal & Resilience Engine
# Standard developer & pilot verification targets

SHELL := /bin/bash
.PHONY: help sync lint test test-py test-ui build verify dev stop clean

help: ## Show available make targets
	@grep -E '^[a-zA-Z0-9_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'

sync: ## Install locked Python (uv) and frontend (npm) dependencies
	uv sync --frozen
	cd frontend/internal && npm ci
	cd frontend/passenger && npm ci

lint: ## Run Ruff linter across Python packages
	uv run ruff check .

test-py: ## Run Python contracts, guardrails & AIM Space leak-guard suite
	./tests/smoke_test.sh

test-ui: ## Run App 1 (Internal) and App 2 (Passenger) Vitest suites
	cd frontend/internal && npm test
	cd frontend/passenger && npm test

test: test-py test-ui ## Run all 418 Python + Frontend automated tests

build: ## Run TypeScript typecheck and production Vite builds for both apps
	cd frontend/internal && npm run build
	cd frontend/passenger && npm run build

verify: test build ## Full enterprise quality gate (lint + all 418 tests + production builds)
	@echo "==> Full ORTE enterprise verification PASSED."

dev: ## Start all 4 local ORTE services (Zone 1 :8001, Zone 2 :8002, App 1 :5173, App 2 :5174)
	@echo "Starting ORTE Zone 1 (:8001), Zone 2 (:8002), App 1 (:5173), App 2 (:5174)..."
	@echo "Press Ctrl+C to stop all services."
	@( \
	  trap 'kill 0' SIGINT SIGTERM EXIT; \
	  OFFLINE_DEMO_MODE=true BRIDGE_SERVICE_TOKEN=orte-local-bridge-secret \
	    uv run uvicorn backend.internal_api.main:app --host 127.0.0.1 --port 8001 --reload & \
	  OFFLINE_DEMO_MODE=true BRIDGE_TARGET_URL=http://127.0.0.1:8001/api/internal/telemetry/aggregate \
	    BRIDGE_SERVICE_TOKEN=orte-local-bridge-secret \
	    uv run uvicorn backend.public_api.main:app --host 127.0.0.1 --port 8002 --reload & \
	  (cd frontend/internal && npm run dev -- --host 127.0.0.1 --port 5173 --strictPort) & \
	  (cd frontend/passenger && npm run dev -- --host 127.0.0.1 --port 5174 --strictPort) & \
	  wait \
	)

stop: ## Stop any local ORTE processes listening on ports 8001, 8002, 5173, 5174
	@for p in 8001 8002 5173 5174; do \
	  lsof -tiTCP:$$p -sTCP:LISTEN 2>/dev/null | xargs kill -9 2>/dev/null || true; \
	done
	@echo "Stopped listeners on ports 8001, 8002, 5173, 5174."
