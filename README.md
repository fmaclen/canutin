# Canutin

Canutin is a personal finance app you run on your own computer or server. It keeps your accounts, assets, transactions, and investments in one place and shows you the whole picture: net worth, balance sheet, cash flow trends, and portfolio performance, in any mix of currencies.

Try it at [demo.canutin.com](https://demo.canutin.com).

![Canutin](docs/screenshot.png)

- Track bank accounts, credit cards, loans, property, vehicles, or anything else with a balance.
- Browse, label, and filter every transaction.
- Follow your investments with securities, trades, and portfolio views.
- Hold balances in multiple currencies with automatic exchange rates.
- Sync balances and transactions from your bank through Plaid, using your own Plaid credentials.
- Let AI agents import statements, label spending, and answer questions about your data.
- Import data in bulk through the API, and revert any import that went wrong.
- Install it as an app on desktop and mobile.

Your data lives in a single SQLite database on your machine and is accessible through a fully documented REST API.

## Quick start

> [!NOTE]
> Version 3 is a preview. Use it with new data or a copy of yours. The stable version is still 2.x, which runs on Docker: see [its instructions](https://github.com/fmaclen/canutin/blob/v2.5.1/README.md).

Canutin is a single file with the app, the API, and the database built in. There is nothing else to install.

1. Download the file for your computer from the newest **Pre-release** on the [releases page](https://github.com/fmaclen/canutin/releases) and extract it into a folder of its own.
2. In that folder, run `./canutin serve`, or `.\canutin.exe serve` on Windows.
3. Follow the link it prints to create your accounts, then open [http://127.0.0.1:8090](http://127.0.0.1:8090).

The [installation guide](docs/installing.md) covers each step in detail.

## Documentation

| I want to…                                      | Guide                                                |
| ----------------------------------------------- | ---------------------------------------------------- |
| Install Canutin and create my accounts          | [Installing](docs/installing.md)                     |
| Reach it from other devices, or keep it running | [Self-hosting](docs/self-hosting.md)                 |
| Back up my data or upgrade                      | [Backups and upgrades](docs/backups-and-upgrades.md) |
| Move from version 2 on Docker                   | [Migrating from v2](docs/migrating-from-v2.md)       |
| Move from version 1                             | [Migrating from v1](docs/migrating-from-v1.md)       |
| Sync my bank                                    | [Syncing banks with Plaid](docs/plaid.md)            |
| Let an AI agent work with my data               | [Using AI agents](docs/ai-agents.md)                 |
| See what usage stats are sent, or turn them off | [Anonymous usage stats](docs/telemetry.md)           |
| Work on Canutin itself                          | [Development](docs/development.md)                   |

## License

Canutin is open source under the [Apache 2.0 license](LICENSE).
