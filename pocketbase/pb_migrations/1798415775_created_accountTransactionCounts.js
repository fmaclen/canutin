/// <reference path="../pb_data/types.d.ts" />
migrate((app) => {
  const collection = new Collection({
    "createRule": null,
    "deleteRule": null,
    "fields": [
      {
        "autogeneratePattern": "",
        "help": "",
        "hidden": false,
        "id": "text3208210256",
        "max": 0,
        "min": 0,
        "name": "id",
        "pattern": "^[a-z0-9]+$",
        "presentable": false,
        "primaryKey": true,
        "required": true,
        "system": true,
        "type": "text"
      },
      {
        "cascadeDelete": false,
        "collectionId": "pbc_2324088501",
        "help": "",
        "hidden": false,
        "id": "relation2100713124",
        "maxSelect": 1,
        "minSelect": 0,
        "name": "account",
        "presentable": false,
        "required": false,
        "system": false,
        "type": "relation"
      },
      {
        "cascadeDelete": true,
        "collectionId": "_pb_users_auth_",
        "help": "",
        "hidden": false,
        "id": "_clone_blHH",
        "maxSelect": 1,
        "minSelect": 0,
        "name": "owner",
        "presentable": false,
        "required": true,
        "system": false,
        "type": "relation"
      },
      {
        "help": "",
        "hidden": false,
        "id": "number2245608546",
        "max": null,
        "min": null,
        "name": "count",
        "onlyInt": true,
        "presentable": false,
        "required": false,
        "system": false,
        "type": "number"
      }
    ],
    "id": "pbc_3120597936",
    "indexes": [],
    "listRule": "@request.auth.id != '' && (owner = @request.auth.id || account.accountShares_via_account.recipient ?= @request.auth.id)",
    "name": "accountTransactionCounts",
    "system": false,
    "type": "view",
    "updateRule": null,
    "viewQuery": "SELECT\n  a.id,\n  a.id AS account,\n  a.owner,\n  CAST((SELECT COUNT(*) FROM transactions t WHERE t.account = a.id) AS INT) AS count\nFROM accounts a",
    "viewRule": "@request.auth.id != '' && (owner = @request.auth.id || account.accountShares_via_account.recipient ?= @request.auth.id)"
  });

  return app.save(collection);
}, (app) => {
  const collection = app.findCollectionByNameOrId("pbc_3120597936");

  return app.delete(collection);
})
