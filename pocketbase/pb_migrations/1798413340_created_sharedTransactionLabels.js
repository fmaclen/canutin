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
        "collectionId": "pbc_2193784671",
        "help": "",
        "hidden": false,
        "id": "relation245846248",
        "maxSelect": 1,
        "minSelect": 0,
        "name": "label",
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
        "id": "_clone_rl6f",
        "maxSelect": 1,
        "minSelect": 0,
        "name": "recipient",
        "presentable": false,
        "required": true,
        "system": false,
        "type": "relation"
      }
    ],
    "id": "pbc_1776307648",
    "indexes": [],
    "listRule": null,
    "name": "sharedTransactionLabels",
    "system": false,
    "type": "view",
    "updateRule": null,
    "viewQuery": "SELECT (s.recipient || l.id) as id, l.id as label, s.recipient\nFROM accountShares s\nCROSS JOIN accounts a ON a.id = s.account\nCROSS JOIN transactions t ON t.account = a.id\nCROSS JOIN json_each(CASE WHEN iif(json_valid(t.labels), json_type(t.labels) = 'array', FALSE) THEN t.labels ELSE json_array(t.labels) END) je\nCROSS JOIN transactionLabels l ON l.id = je.value\nGROUP BY l.id, s.recipient",
    "viewRule": null
  });

  return app.save(collection);
}, (app) => {
  const collection = app.findCollectionByNameOrId("pbc_1776307648");

  return app.delete(collection);
})
