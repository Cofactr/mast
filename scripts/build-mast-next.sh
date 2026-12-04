#!/bin/bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
export CARGO_TARGET_DIR="$root/target"
export npm_config_cache="$CARGO_TARGET_DIR/npm-cache"
cd "$root/apps/mast-next"

# Tauri runs the frontend build through beforeBuildCommand.
npx --yes @tauri-apps/cli@2 build --bundles app
printf '\nBundle: %s\n' "$CARGO_TARGET_DIR/release/bundle/macos/Mast Next.app"
