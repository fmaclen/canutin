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
        "cascadeDelete": true,
        "collectionId": "_pb_users_auth_",
        "help": "",
        "hidden": false,
        "id": "_clone_tfri",
        "maxSelect": 1,
        "minSelect": 0,
        "name": "recipient",
        "presentable": false,
        "required": true,
        "system": false,
        "type": "relation"
      },
      {
        "cascadeDelete": false,
        "collectionId": "pbc_1452358580",
        "help": "",
        "hidden": false,
        "id": "relation3315324353",
        "maxSelect": 1,
        "minSelect": 0,
        "name": "security",
        "presentable": false,
        "required": false,
        "system": false,
        "type": "relation"
      }
    ],
    "id": "pbc_1384511025",
    "indexes": [],
    "listRule": null,
    "name": "sharedSecurities",
    "system": false,
    "type": "view",
    "updateRule": null,
    "viewQuery": "SELECT\n  (sh.id || s.id) AS id,\n  sh.recipient AS recipient,\n  s.id AS security\nFROM accountShares sh\nJOIN accounts a ON a.id = sh.account\nJOIN securities s ON s.id IN (\n  SELECT security FROM securityBalances WHERE account = a.id\n  UNION\n  SELECT security FROM securityTransactions WHERE account = a.id\n)",
    "viewRule": null
  });

  return app.save(collection);
}, (app) => {
  const collection = app.findCollectionByNameOrId("pbc_1384511025");

  return app.delete(collection);
})
