# acountee API

Base URL: `https://www.acountee.com/api` (use `www`; a redirect from the bare domain can drop the `Authorization` header).

## Auth

Create a key in the app under **Settings → API keys**, then send it on every request:

```
Authorization: Bearer ack_...
```

A key reaches only your own books. Revoke it in the same place. There are no delete endpoints.
Treat the key like a password: keep it out of code, chats and URLs.

The examples assume:

```bash
export ACOUNTEE_KEY="ack_..."
```

## Conventions

- Dates are `YYYY-MM-DD`.
- `amount` is signed: negative is an expense, positive is income. You may instead send a positive amount with `"type": "expense"` or `"income"`. Responses show both.
- `currency` must match the account's currency. Nothing is converted.
- Ids may be numbers or text (`__unallocated__` is each account's Unallocated envelope). Send them back as received.
- Errors return `{"error": "..."}` with 400 (invalid, plus `index` for a bad batch row), 401 (key), 404, 405, 409 (conflict, retry) or 500.

## GET /accounts

Accounts with envelopes and balances, plus investment holdings (for their ids).

```bash
curl -H "Authorization: Bearer $ACOUNTEE_KEY" https://www.acountee.com/api/accounts
```

```json
{
  "accounts": [{ "id": 1700000000001, "name": "BPI", "currency": "PHP", "balance": 1500,
    "envelopes": [{ "id": "__unallocated__", "name": "Unallocated", "balance": 1000, "budget": null, "goal": null }] }],
  "holdings": [{ "id": 1700000000100, "name": "AAPL", "investment": "Brokerage", "bucket": "Stocks", "currency": "USD", "value": 2400 }]
}
```

## GET /transactions

All query parameters are optional. `from` and `to` are inclusive; `account` is an account id. Newest first.

```bash
curl -H "Authorization: Bearer $ACOUNTEE_KEY" \
  "https://www.acountee.com/api/transactions?from=2026-12-01&to=2026-12-31&account=1700000000001"
```

## POST /transactions

Send one object, an array, or `{"transactions": [...]}` (up to 200).

| Field | Required | Notes |
|---|---|---|
| `account_id` | yes | |
| `envelope_id` | no | Unallocated if left out |
| `date` | yes | |
| `payee` | yes | The description shown in the app |
| `amount` | yes | |
| `currency` | yes | |
| `tag` | no | A new tag is added to your tag list |
| `note` | no | |
| `external_id` | no | Your own unique id. A repeat is skipped |

```bash
curl -X POST https://www.acountee.com/api/transactions \
  -H "Authorization: Bearer $ACOUNTEE_KEY" -H "Content-Type: application/json" \
  -d '[{"account_id":1700000000001,"date":"2026-12-01","payee":"Grab","amount":-180,"currency":"PHP","tag":"Transport","external_id":"bank-8841"}]'
```

```json
{ "created": [{ "id": 1796083200000, "account_id": 1700000000001, "envelope_id": "__unallocated__", "date": "2026-12-01",
    "payee": "Grab", "amount": -180, "type": "expense", "currency": "PHP", "tag": "Transport", "note": "", "external_id": "bank-8841" }],
  "skipped": [] }
```

Status is 201 if anything was created, 200 if everything was a duplicate. A batch is all or nothing: one invalid row saves none.
Duplicates are matched on `external_id` across all accounts. If you delete such a transaction in the app, sending it again re-adds it.

## PATCH /transactions/:id

Any of `tag`, `envelope_id`, `account_id`, `payee`, `amount` (with optional `type`), `date`. Balances adjust automatically.
Moving to another account requires the same currency; if you send `account_id` without `envelope_id`, it goes to Unallocated.

```bash
curl -X PATCH https://www.acountee.com/api/transactions/1796083200000 \
  -H "Authorization: Bearer $ACOUNTEE_KEY" -H "Content-Type: application/json" \
  -d '{"tag":"Food","amount":-200}'
```

Editing one side of a transfer does not change the other side.

## POST /holdings/:id/value

Sets the current value and adds a point to the holding's history.

```bash
curl -X POST https://www.acountee.com/api/holdings/1700000000100/value \
  -H "Authorization: Bearer $ACOUNTEE_KEY" -H "Content-Type: application/json" \
  -d '{"value":2550.25}'
```

## Setup (once)

Run `supabase/api.sql` in the Supabase SQL Editor (after `supabase/assistants.sql`), then deploy.
Changes made through the API appear under **Settings → Assistants → Activity**.
