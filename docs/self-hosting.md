# Self-hosting Canutin

How to reach Canutin from other devices, keep it running, and change its settings. [Install it](installing.md) first.

## Opening it to other devices

By default only the computer running Canutin can reach it. To use it from other devices, serve it over HTTPS in one of two ways:

- **With a reverse proxy**, send a whole domain such as `https://canutin.example.com` to `127.0.0.1:8090`. Forward every path, including `/api/` and `/_/`, and allow long-lived connections for realtime updates: they are quiet for up to 5 minutes at a time, so raise shorter idle timeouts, such as nginx's 60-second `proxy_read_timeout`.
- **Without one**, run `./canutin serve canutin.example.com` on a server that domain points to. Canutin listens on ports 80 and 443 and gets its own certificate. On Linux, using those ports needs extra permission: `sudo setcap cap_net_bind_service=+ep canutin`, repeated after each upgrade.

On a network you trust, `./canutin serve --http 0.0.0.0:8090` accepts connections from any device, without encryption.

## Protecting the admin UI

The admin UI is reachable wherever the app is. To restrict it at your proxy, cover `/_`, `/_/*`, and `/api/collections/_superusers/*` on every domain that reaches Canutin. Leave the rest of `/api/` open, or the app stops working.

Restrict them by IP address or VPN. A password prompt works only on `/_` and `/_/*`: the admin UI sends its own credentials to `/api/`, and the two cannot be combined.

## Running in the background

On Linux with systemd, save this as `/etc/systemd/system/canutin.service`, with your own user and folder:

```ini
[Unit]
Description=Canutin
After=network-online.target
Wants=network-online.target

[Service]
User=you
ExecStart=/home/you/canutin/canutin serve
EnvironmentFile=-/home/you/canutin/.env
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

Then run `sudo systemctl enable --now canutin`.

## Settings

Canutin works without any settings. The optional ones are environment variables. Set them in the terminal before starting Canutin, or in the `.env` file named in the systemd service above; Canutin does not read a `.env` file by itself. Restart Canutin after changing them.

| Setting                                                  | Purpose                                                              |
| -------------------------------------------------------- | -------------------------------------------------------------------- |
| `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV`           | [Bank syncing](plaid.md)                                             |
| `TELEMETRY_DISABLED`                                     | `true` turns off [anonymous usage stats](telemetry.md)               |
| `PUBLIC_PLAUSIBLE_DOMAIN`, `PUBLIC_PLAUSIBLE_SCRIPT_URL` | [Plausible](https://plausible.io) analytics, off unless both are set |

For Plausible, use the site domain and script URL from your installation:

```dotenv
PUBLIC_PLAUSIBLE_DOMAIN=canutin.example.com
PUBLIC_PLAUSIBLE_SCRIPT_URL=https://plausible.example.com/js/script.js
```
