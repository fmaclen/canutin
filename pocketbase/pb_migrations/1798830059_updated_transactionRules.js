/// <reference path="../pb_data/types.d.ts" />
migrate((app) => {
  const collection = app.findCollectionByNameOrId("pbc_3914483207")

  // add field
  collection.fields.addAt(5, new Field({
    "help": "",
    "hidden": false,
    "id": "bool899468903",
    "name": "excludeFromTotals",
    "presentable": false,
    "required": false,
    "system": false,
    "type": "bool"
  }))

  // update field
  collection.fields.addAt(4, new Field({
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
  }))

  return app.save(collection)
}, (app) => {
  const collection = app.findCollectionByNameOrId("pbc_3914483207")

  // remove field
  collection.fields.removeById("bool899468903")

  // update field
  collection.fields.addAt(4, new Field({
    "cascadeDelete": true,
    "collectionId": "pbc_2193784671",
    "help": "",
    "hidden": false,
    "id": "relation245846248",
    "maxSelect": 1,
    "minSelect": 0,
    "name": "label",
    "presentable": false,
    "required": true,
    "system": false,
    "type": "relation"
  }))

  return app.save(collection)
})
