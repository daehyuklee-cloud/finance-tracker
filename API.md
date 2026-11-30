# acountee API

Base URL: `https://www.acountee.com/api` (use `www`; a redirect from the bare domain can drop the `Authorization` header).

## Auth

Create a key in the app under **Settings → API keys**, then send it on every request:

```
Authorization: Bearer ack_...
```

A key reaches only your own books. Revoke it in the same place. The only delete is for transactions the same key created.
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

Editing one side of a transfer does not change the other side, and its direction cannot be flipped.
Add `"strict_tags": true` to reject unknown tags (also works on POST; for an array body use `?strict_tags=true`).

## PATCH /transactions (bulk)

Up to 200 changes, each with an `id` plus any fields above. All or nothing: an error reports the row's `index` and nothing is saved.

```bash
curl -X PATCH https://www.acountee.com/api/transactions \
  -H "Authorization: Bearer $ACOUNTEE_KEY" -H "Content-Type: application/json" \
  -d '{"strict_tags":true,"transactions":[{"id":1796083200000,"tag":"Food"},{"id":1796083200001,"payee":"Meralco"}]}'
```

## DELETE /transactions/:id

Only for transactions this key created; anything else returns 403. Deleting either side of a transfer removes both. Balances are restored.
A new key cannot delete what an older key created.

```bash
curl -X DELETE https://www.acountee.com/api/transactions/1796083200000 -H "Authorization: Bearer $ACOUNTEE_KEY"
```

```json
{ "deleted": [{ "id": 1796083200000, "payee": "Grab", "amount": -180 }] }
```

## GET /tags

```bash
curl -H "Authorization: Bearer $ACOUNTEE_KEY" https://www.acountee.com/api/tags
```

```json
{ "tags": ["Food", "Transport", "Rent"] }
```

## POST /transfers

Records both sides, linked by `transfer_id`, like the app's ⇄ button. The source envelope must hold `from_amount + fee`.

| Field | Required | Notes |
|---|---|---|
| `from_account_id`, `to_account_id` | yes | |
| `from_envelope_id`, `to_envelope_id` | no | Unallocated if left out |
| `date` | yes | |
| `from_amount` | yes | Excludes the fee |
| `to_amount` | if currencies differ | Same currency: must equal `from_amount` |
| `rate` | no | `to_amount / from_amount`; computed if left out, rejected if off by more than 1% |
| `fee` | no | In the source currency, taken on top |
| `payee`, `note` | no | `payee` replaces the default description on both sides |
| `count_in_budget` | no | Default `false` |
| `external_id` | no | A repeated transfer is skipped |

```bash
curl -X POST https://www.acountee.com/api/transfers \
  -H "Authorization: Bearer $ACOUNTEE_KEY" -H "Content-Type: application/json" \
  -d '{"from_account_id":1700000000001,"to_account_id":1700000000002,"date":"2026-12-02","from_amount":10000,"to_amount":232.5,"fee":50,"external_id":"wise-551"}'
```

```json
{ "created": [{ "transfer_id": "tr_1796169600000", "date": "2026-12-02", "from_amount": 10000, "fee": 50, "to_amount": 232.5,
    "rate": 0.02325, "external_id": "wise-551",
    "from": { "id": 1796169600000, "amount": -10050 }, "to": { "id": 1796169600001, "amount": 232.5 } }],
  "skipped": [] }
```

(`from` and `to` are full transaction objects; shortened here.)

## GET /transfers

`from` and `to` are optional inclusive dates. Lists linked transfers with both sides. Transfers made in the app before linking was added are not listed.
`GET /transactions` also shows `transfer_id` and the other side under `linked`.

```bash
curl -H "Authorization: Bearer $ACOUNTEE_KEY" "https://www.acountee.com/api/transfers?from=2026-12-01&to=2026-12-31"
```

## POST /envelopes/move

Moves money between envelopes of one account; the account balance doesn't change. It is recorded as a linked transfer and doesn't count against budgets. Optional `note`, `external_id`.

```bash
curl -X POST https://www.acountee.com/api/envelopes/move \
  -H "Authorization: Bearer $ACOUNTEE_KEY" -H "Content-Type: application/json" \
  -d '{"account_id":1700000000001,"from_envelope_id":"__unallocated__","to_envelope_id":1700000000011,"amount":500,"date":"2026-12-02","note":"Top up"}'
```

## PATCH /envelopes/:id

Sets `budget` (monthly limit) and/or `goal`. Send `null` or `0` to remove. Add `account_id` if the id isn't unique. Unallocated can't have either.

```bash
curl -X PATCH https://www.acountee.com/api/envelopes/1700000000011 \
  -H "Authorization: Bearer $ACOUNTEE_KEY" -H "Content-Type: application/json" \
  -d '{"budget":8000,"goal":null}'
```

## GET /budgets?month=YYYY-MM

Budgets and goals, calculated like the Dashboard. `month` defaults to the current one. "Today" is UTC+8 unless you pass `today=YYYY-MM-DD`.
`days_left` includes today (0 for past months). `per_day` is null when over budget or no days remain. Goals show current balances, whatever the month.

```bash
curl -H "Authorization: Bearer $ACOUNTEE_KEY" "https://www.acountee.com/api/budgets?month=2026-12"
```

```json
{ "month": "2026-12", "today": "2026-12-10",
  "budgets": [{ "account_id": 1700000000001, "account": "BPI", "envelope_id": 1700000000011, "envelope": "Food", "currency": "PHP",
    "limit": 8000, "spent": 2600, "remaining": 5400, "days_left": 22, "per_day": 245.45 }],
  "goals": [{ "account_id": 1700000000001, "account": "BPI", "envelope_id": 1700000000012, "envelope": "Emergency", "currency": "PHP",
    "target": 100000, "current": 75000, "percent": 75 }] }
```

## POST /holdings/:id/value

Sets the current value and adds a point to the holding's history.

```bash
curl -X POST https://www.acountee.com/api/holdings/1700000000100/value \
  -H "Authorization: Bearer $ACOUNTEE_KEY" -H "Content-Type: application/json" \
  -d '{"value":2550.25}'
```

## Setup (once)

Run `supabase/api.sql` in the Supabase SQL Editor (after `supabase/assistants.sql`), then deploy. Run it again after upgrading; deleting needs the latest version.
Only transactions created after that run can be deleted through the API.
Changes made through the API appear under **Settings → Assistants → Activity**.
