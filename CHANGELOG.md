# Changelog

All notable changes to Retro Mac. Dates are when the change landed in this public repo.

## [Unreleased] — December 2026 sync with the running kiosk

Ported from the kiosk that has been running 24/7 since November, minus anything tied to one person's setup.

### Added
- **Esc to cancel a recording.** Press Esc (or tap the LISTENING / GOT IT banner) while the mic is open or the clip is
  still being transcribed, and the recording is thrown away: the server stops it (`POST /ptt/cancel`), vetoes the
  transcript turn that Hermes still submits (the plugin answers `[SILENT]`, so no model call and nothing is spoken) and
  shows `CANCELED. NOTHING WAS SENT`. Works in push-to-talk and wake-word mode. Chat platforms (Telegram, Discord, ...)
  are never vetoed, a fresh Space tap clears the veto, and an Esc that lands while the mic is still opening turns the
  late recording off again. The banner hints `ESC = CANCEL`. `/health` reports `ptt_cancel`.
- `tests/test_cancel.py` (runs in `tests/run_all.py` against the fake-TUI server).
- `voice/whisper_fast.py` converts non-WAV input (for example an `.ogg`/opus voice note from a chat platform) to 16 kHz
  mono WAV with `ffmpeg` before calling `whisper-cli`. Skipped when ffmpeg is not installed.

### Changed
- The window legend under the dashboard never falls back to bare digits: when space is tight the `SPACE=TALK` plate
  shrinks to `SPC=TALK` and then goes away before any window label is abbreviated further (an alert count or LOG
  unread count used to push it to "1 2 3 4 5 6 7").
- The REC-edge logic of the voice watcher is now `rec_edge()` in `server/server.py`, and `tests/testsrv.py` drives
  that same function instead of a copy, so the fake-TUI tests exercise the real state machine. `POST /_rec` on the test
  server simulates a recording started outside the kiosk (wake word, hand key).

### Fixed
- The hidden tone slider no longer swallows clicks on the window legend beneath it, and stays hidden on skins that
  ignore tone (AOL).
- `scripts/doctor.sh` no longer reports the Hermes plugin as disabled when `plugins.enabled` is written as an
  indented YAML list (`  - retro_mac_face`).

## 2026-12-13
- GitHub Actions CI: `tests/run_all.py` on Python 3.11 with Node, README badge.

## 2026-11-16 — first public release
- Pixel faces with local Piper TTS and lip-sync, push-to-talk and optional wake word, crew activity panel, dashboard
  (weather, agenda, reminders, attention list), click-in windows (TODAY, CREW, WEATHER, HOUSE, ALERTS, LIMITS, LOG),
  AOL / Windows 98 skin, classic Mac menu bar, four clocks, anti burn-in, demo mode, Hermes plugin, launchd autostart,
  `scripts/doctor.sh`.
