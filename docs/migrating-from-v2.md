# Migrating from Canutin v2

Canutin v2 ran on Docker as two services. Version 3 is a single file and is not published as a Docker image. Moving copies your data out and leaves the Docker setup as it was, so you can go back to it.

## Before you start

[Download and extract](installing.md#download) version 3 into a new folder, but don't start it yet.

## Move your data

1. In the folder with your `docker-compose.yml`, stop Canutin and copy its data next to the new executable, where there must be no `pb_data` folder yet:

   ```bash
   docker compose stop
   docker compose cp pocketbase:/app/pocketbase/pb_data /path/to/canutin/pb_data
   ```

   If you ran Docker with `sudo`, make the copy yours: `sudo chown -R "$USER" /path/to/canutin/pb_data`.

2. Carry over any `PLAID_*`, `PUBLIC_PLAUSIBLE_*`, and `TELEMETRY_DISABLED` [settings](self-hosting.md#settings). `PUBLIC_PB_URL` and `ORIGIN` are gone.
3. If you use a proxy, [restrict the admin UI](self-hosting.md#protecting-the-admin-ui) on the app's domain first, because it is now reachable there too. Then point the app's domain at `127.0.0.1:8090`; keeping the same address keeps people signed in. Point the old backend domain there as well if import scripts or AI agents use it.
4. Start Canutin with `./canutin serve` and check your accounts.

## Go back to v2

Stop Canutin, restore your proxy rules, and run `docker compose start` in the old folder. Anything you changed in version 3 stays in version 3.

Keep the Docker volume until you are sure. `docker compose down --volumes` deletes it.
