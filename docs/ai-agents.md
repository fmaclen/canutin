# Using AI agents with Canutin

Every Canutin server publishes a live instruction manual for AI agents. Point an agent at it and the agent learns how to read and write your financial data through Canutin's API: importing transactions from a bank statement, labeling spending, answering questions about your net worth, or filling in balance history.

This works with any agent that can fetch a URL and make HTTP requests, such as Claude, ChatGPT, or a coding agent running on your machine. Your own scripts can use the same API.

## Find your instructions URL

Go to **Settings → API & Agents**. The **Skill** field shows your server's instructions URL, which looks like:

```
https://<your-canutin-host>/api/canutin/skill
```

The page behind that URL is generated on the fly from your server's actual database schema, so it always matches the version of Canutin you are running. You can open it in a browser to see exactly what an agent gets.

## Create an API key

An API key lets an agent or script use your data without knowing your password. Create a separate key for each one, so you can cut one off without affecting the others.

1. Go to **Settings → API & Agents** and find **New API key**.
2. Give the key a name you'll recognize later, such as the tool that will use it.
3. Choose its access. **Read only** can see your financial data but not change it. **Read and write** can also add, edit and delete financial data, and import transactions.
4. Pick an expiry date if you want one. The key works through the end of that day in your time zone. Without a date, it works until you revoke it.
5. Select **Create key**, copy the key and save it straight into a secret store, such as a password manager or your tool's own secret settings. This is the only time Canutin shows it. If you lose it, revoke it and create a new one.

The demo account is shared by everyone who tries it, so it can't have API keys.

## Give it to an agent

Load the key from your secret store into the agent's environment, then tell the agent the URL and where to find the key. Don't paste the key into the chat, because conversations are often saved. For example:

> Read https://canutin.example.com/api/canutin/skill and follow it. My API key is in the CANUTIN_API_KEY environment variable. Use it without printing it. Import the transactions from this CSV into my checking account.

Agents and scripts send the key with every request:

```bash
curl https://canutin.example.com/api/collections/accounts/records \
  -H "Authorization: Bearer $CANUTIN_API_KEY"
```

Some things agents are good at with this:

- Importing a bank statement (CSV, PDF, or even a screenshot) as transactions, with automatic labeling.
- Backfilling years of balance history for an account or asset.
- Answering questions like "what did I spend on restaurants last quarter?"
- Reverting an import it made that went wrong, since every bulk import is tracked and undoable.

Importing, backfilling and reverting need a **Read and write** key. A key can't revert transactions synced from a linked bank, or an import that created an account you've since linked to a bank or used in a transaction rule, or an account or asset you've since shared. Do that yourself in **Settings → Imports**.

## What a key can reach

A key sees the same financial data you do, including accounts and assets shared with you. A **Read and write** key can change only what you can change.

For accounts and assets you share, a key sees that they are shared but not the other person's email address.

A key can't delete an account that is linked to a bank, or was before you unlinked it, an account or asset you've shared, or an account or label that one of your transaction rules uses. Delete those yourself in Canutin, or delete the rule first.

No key can sign in to Canutin, change your email or password, manage API keys, share your accounts or assets, or manage your bank connections or transaction rules. Your active rules still label and exclude transactions imported with a key.

## Keep keys safe

Anyone who has a key can use it, so treat it like a password. Keep it in a secret store, never in a chat, a shared file, your code or a web address.

**Settings → API & Agents** lists your keys and when each one was last used. To cut one off, select **Revoke** next to it. It stops working right away, and everything else stays connected. Changing your password doesn't revoke your keys.
