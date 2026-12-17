# opencode-go-pace-footer

OpenCode Go quota meter on its own full-width single line above the OpenCode v2 prompt (chat area): compact bars with an elapsed-time **pace marker**, remaining quota, headroom / over-pace indicator, and inline reset countdowns.

```text
5h ░┃░░░░  100% 4h 10m  wk █░┃░░░  88% 4d 10h  mo █┃░░░░  91% 26d 18h
```

## Features

- **5-hour, weekly, and monthly OpenCode Go windows** in one compact footer block — no sidebar needed.
- **Pace marker** (`┃`): sits at the share of the window that has elapsed. Fill **behind** the marker means you are using quota slower than time is passing (safe headroom); fill **past** the marker means you are over sustainable pace and should slow down.
- **Remaining quota** (`%`) with color thresholds: green normally, yellow at ≤30% remaining, red at ≤10% remaining or when rate-limited.
- **Headroom / over-pace arrows** (`⇣24%` / `⇡3%`) in narrow layouts and in the detail dialog: how many percentage points you can spend right now and stay on pace, or how far over pace you are.
- **Reset countdowns** (`4h 10m`) inline right after each window's percentage, all on one line.
- **Forecast line** (`forecast at current pace: 5h 4% · wk 32% · mo 65% used by reset`) in a distinct info color below the meter; narrow layouts fall back to the monthly window only.
- **Responsive** to terminal width and live resizes.
- **Click the line** to open a colored detail dialog with bars, remaining/used/elapsed percentages, reset countdown, pace explanation, and a per-window forecast at current pace.
- **Reads your existing OpenCode Console sign-in** from the local v2 database — OAuth device sign-in or API key. No extra config or token copying.
- **No telemetry.** The only network call is the OpenCode Go usage endpoint. Credentials are read locally and never printed.

Inspired by [agy-powerline](https://github.com/wassim-azi/agy-powerline)'s quota pace marker.

## Requirements

- OpenCode **v2** (tested on v2.5.1) with TUI plugins (`@opencode/plugin/tui`).
- An active **OpenCode Go** subscription / Console sign-in connected in OpenCode via `/connect`.
- OpenCode's data directory is read from `~/.local/share/opencode/` by default (`OPENCODE_DATA_DIR` / `XDG_DATA_HOME` are respected; `OPENCODE_DB` can point directly at a database file).

## Install

From GitHub:

```sh
opencode plugin add github:powerplayguy84/opencode-go-pace-footer
```

Or clone it into OpenCode's local plugin directory:

```sh
git clone https://github.com/powerplayguy84/opencode-go-pace-footer \
  ~/.config/opencode/plugins/opencode-go-pace-footer
```

Then restart OpenCode, or run `/reload` in the TUI.

Uninstall by removing the plugin (`opencode plugin remove opencode-go-pace-footer` or delete the cloned folder) and restarting.

## Responsive layout

| Terminal width | Display |
| --- | --- |
| ≥170 cols | all 3 windows, 10-cell bars |
| ≥150 cols | all 3 windows, 8-cell bars |
| ≥135 cols | all 3 windows, 6-cell bars |
| ≥115 cols | all 3 windows, 4-cell bars |
| ≥95 cols | all 3 windows, 3-cell bars |
| ≥72 cols | tightest window only, 5-cell bar, headroom arrow |
| ≥56 cols | tightest window only, 3-cell bar, headroom arrow |
| <56 cols | tightest window only, text (`wk 88% ⇣24%`) |

"Tightest" is the window with the least quota remaining, breaking ties by the highest over-pace delta. The line is right-aligned, updates on terminal resize, and uses the `session.composer.top` slot, so it spans the full prompt width instead of sharing the status footer row with the cwd, context widget, and shortcuts.

The plugin stays hidden on the initial/new-chat screen and registers its slot only once you're in a session. Text runs use `wrapMode="none"` so the line never breaks a bar or reset label across lines.

## How the numbers work

- Each window's elapsed share is derived from its reset time and its fixed length: 5 hours for rolling, 7 days for weekly, and one calendar month for monthly.
- `used%` is the API's `percent`. `remaining% = 100 - used%`.
- `paceDelta = used% - elapsed%` (percentage points). Negative means under pace (`⇣` headroom); positive means over pace (`⇡`).
- The detail dialog translates that into "you can spend up to X% more now and still be on pace" or "slow down by about X% to last until reset".
- Usage is fetched from `https://opencode.ai/inference/go/v1/usage` (falling back to `https://opencode.ai/zen/go/v1/usage`) every 60 seconds; relative times and the pace marker recompute every 30 seconds.

## Privacy

- Reads credentials read-only from the `credential` table where `integration_id = 'opencode'` in the local OpenCode SQLite database.
- Sends the credential only to the OpenCode usage endpoint (`opencode.ai`) with the standard org header.
- Writes nothing to the database, no analytics, no external requests.

## License

[MIT](LICENSE)
