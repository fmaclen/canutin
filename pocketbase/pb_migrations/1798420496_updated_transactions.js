/// <reference path="../pb_data/types.d.ts" />
migrate((app) => {
  const collection = app.findCollectionByNameOrId("pbc_3174063690")

  // update collection data
  unmarshal({
    "indexes": [
      "CREATE INDEX idx_transactions_importSession ON transactions (importSession, owner)",
      "CREATE INDEX idx_transactions_externalId ON transactions (externalId, account, owner) WHERE externalId IS NOT ''",
      "CREATE INDEX idx_transactions_account_date ON transactions (account, date)",
      "CREATE INDEX idx_transactions_excluded_date ON transactions (excluded, date)"
    ]
  }, collection)

  return app.save(collection)
}, (app) => {
  const collection = app.findCollectionByNameOrId("pbc_3174063690")

  // update collection data
  unmarshal({
    "indexes": [
      "CREATE INDEX idx_transactions_importSession ON transactions (importSession, owner)",
      "CREATE INDEX idx_transactions_externalId ON transactions (account, externalId, owner) WHERE externalId != ''",
      "CREATE INDEX idx_transactions_account_date ON transactions (account, date)",
      "CREATE INDEX idx_transactions_excluded_date ON transactions (excluded, date)"
    ]
  }, collection)

  return app.save(collection)
})
