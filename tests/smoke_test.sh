#!/usr/bin/env bash
set -euo pipefail

echo "==> [1/2] Running ruff lint check..."
uv run ruff check .

echo "==> [2/2] Running pytest (contracts, guardrails & AIM Space leak-guard)..."
uv run pytest -v

echo "==> Smoke test PASSED."
