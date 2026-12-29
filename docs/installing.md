# Installing Canutin

Canutin runs on Linux, macOS, and Windows as a single file. It works on your own computer or on a server.

## Download

Open [Releases](https://github.com/fmaclen/canutin/releases) and choose the newest one marked **Pre-release**; version 3 is a preview, and 2.x releases have no downloads. Under **Assets**, pick the file for your computer:

| System              | Intel or AMD                 | ARM                                          |
| ------------------- | ---------------------------- | -------------------------------------------- |
| Linux               | `canutin-linux-amd64.tar.gz` | `canutin-linux-arm64.tar.gz`                 |
| macOS 13 or newer   | `canutin-macos-amd64.tar.gz` | `canutin-macos-arm64.tar.gz` (Apple silicon) |
| Windows 10 or newer | `canutin-windows-amd64.zip`  | `canutin-windows-arm64.zip`                  |

The files are not signed, so macOS and Windows may warn you or refuse to open them. To check that a download is intact, get `checksums.txt` from the same release into the same folder and run the line for your system:

```bash
sha256sum --check --ignore-missing checksums.txt       # Linux
shasum -a 256 --check --ignore-missing checksums.txt   # macOS
```

On Windows, run `Get-FileHash <file>` in PowerShell and compare the result with the line in `checksums.txt`.

## Start it

Extract the file into a folder of its own, open a terminal there, and run:

```bash
./canutin serve
```

On Windows, run `.\canutin.exe serve`. Press `Ctrl+C` in the terminal to stop Canutin.

## Create your accounts

1. The first time it starts, Canutin prints a link for creating your superuser account and tries to open it in your browser. On a server without a browser, create it from the terminal instead:

   ```bash
   ./canutin superuser create you@example.com yourpassword
   ```

2. Sign in to the admin UI at [http://127.0.0.1:8090/\_/](http://127.0.0.1:8090/_/) and add a regular user to the `users` collection. Public sign-ups are closed by default.
3. Open [http://127.0.0.1:8090](http://127.0.0.1:8090) and log in as that user.

The admin UI and the app share browser storage. Use a separate browser profile or a private window for the admin UI, especially if you turn on analytics.

## Next steps

Canutin is now reachable only from this computer. See [Self-hosting](self-hosting.md) to use it from other devices, and [Backups and upgrades](backups-and-upgrades.md) to keep your data safe.
