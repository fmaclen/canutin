# Backups and upgrades

Everything Canutin stores is in the `pb_data` folder next to the executable, wherever you start it from. To keep it somewhere else, add `--dir /path/to/pb_data` to every command.

## Back up

Stop Canutin and copy the `pb_data` folder. Copying it while Canutin is running can give you an incomplete backup.

## Upgrade

1. Stop Canutin and back up `pb_data`.
2. [Download](installing.md#download) the newer version and extract it over the old executable. `pb_data` is left alone.
3. Start Canutin again. It updates the database on its own.

Settings and `./canutin --version` show the version you are running.

## Go back to the previous version

An older version may not open a database that a newer one has updated. Stop Canutin, restore both the previous executable and the backup you made before upgrading, and start it again. Changes made since that backup are lost.
