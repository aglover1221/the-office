#!/bin/bash
set -e

# Configure gh CLI auth if token provided
if [ -n "$GITHUB_TOKEN" ]; then
  echo "$GITHUB_TOKEN" | gh auth login --with-token 2>/dev/null || true
  gh auth setup-git 2>/dev/null || true
fi

# Clone or update the workspace repo
if [ -n "$GITHUB_REPO" ]; then
  WORKSPACE="/home/office/workspace/$(basename "$GITHUB_REPO" .git)"
  if [ -d "$WORKSPACE/.git" ]; then
    echo "[entrypoint] Pulling latest in $WORKSPACE"
    git -C "$WORKSPACE" pull --ff-only 2>/dev/null || true
  else
    echo "[entrypoint] Cloning $GITHUB_REPO"
    gh repo clone "$GITHUB_REPO" "$WORKSPACE"
  fi
fi

exec node dist/index.js
