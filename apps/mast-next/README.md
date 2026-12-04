# Mast Next

Mast Next is an experimental web and desktop interface for Mast. It starts in read-only mode. The Read-only switch persists on this computer; while it is on, Mast Next refuses decision writes before they reach the engine. Turning it off enables supported decisions and records a local audit log.

## Run with real data

Start Mast and leave it running. With Node 22 and the app's npm dependencies installed, run:

```sh
cd apps/mast-next
npm run dev:real
```

Open http://127.0.0.1:5182. The script starts the local development bridge and Vite, and stops both on exit. First build the bridge if `target/debug/mast-next-dev-bridge` does not exist:

```sh
CARGO_TARGET_DIR="$PWD/../../target" cargo build --manifest-path src-tauri/Cargo.toml --bin mast-next-dev-bridge
```

## Build the desktop app

With Node 22, npm dependencies, Rust, and the macOS build prerequisites installed, run from the repository root:

```sh
./scripts/build-mast-next.sh
```

The script builds the frontend and release bundle without installing or launching it. The bundle is `target/release/bundle/macos/Mast Next.app` in this worktree. The script uses the Tauri 2 CLI through `npx`.

## Engine connection

The desktop app connects to the running Mast engine over a local WebSocket. It uses `MAST_IPC_PORT` when set, or port 27654 otherwise. In a browser, the local development bridge provides the same API over HTTP and server-sent events on port 5181. Only the local development origins are accepted.

## Known gaps

Board columns are inferred from item status and open requests; workflow definitions are not connected yet. Usage history is unavailable. Item links are internal references until Mast supports opening items through a URL. Transcript titles for untitled chats may appear after the initial snapshot. Decisions can be enabled with the Read-only switch, but there is a race between checking a request and resolving it on engines without an atomic revision precondition.
