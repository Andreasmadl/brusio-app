# Brusio

Brusio is a small, self-hosted **voice chat for gaming groups** (about 15 people). Voice only: no text chat.

- Voice channels with presence, speaking indicator, mute/deafen and per-person volume
- Voice activation with RNNoise noise suppression (WASM AudioWorklet), noise gate, high-pass filter, compressor
- Opus with DTX and RED for packet-loss resilience
- Soundboard and join/leave sounds (converted server-side with ffmpeg, played locally by each client)
- On-demand screen sharing: the stream is only sent when someone clicks "Watch"
- Invite-only accounts with passkeys (WebAuthn), admin panel, profile photos, personal nicknames

## Download

- **Web / installable web app:** open your server's address in Edge or Chrome and choose *Install Brusio*.
- **Windows app:** the installer is published by the release workflow of this repository
  (`.github/workflows/desktop.yml`); the running instance serves it at `/download/windows`.
  The app is a thin [Tauri 2](https://tauri.app) shell around the web UI with a tray icon, optional start with
  Windows and signed automatic updates. It does not install drivers, services or anything outside the user profile,
  and it can be removed from *Settings → Apps*.

## Repository layout

| Path | What |
|---|---|
| `packages/shared` | Types and protocol shared by server and clients |
| `apps/server` | Fastify + SQLite API: accounts, invites, passkeys, channels, sounds, LiveKit tokens |
| `apps/web` | React + Vite + livekit-client UI (also loaded by the desktop app) |
| `apps/desktop` | Tauri 2 shell for Windows (tray, autostart, single instance, updater) |

Media goes through a self-hosted [LiveKit](https://livekit.io) SFU.

## Building

```sh
npm ci
npm run build              # shared, server and web
cd apps/desktop && npx tauri build --bundles nsis   # Windows installer (on Windows)
```

Windows releases are built only by GitHub Actions from tags `desktop-vX.Y.Z` in this repository.

## Security and privacy

See [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md) and [PRIVACY.md](PRIVACY.md).

## License

[MIT](LICENSE)
