# Usage API v1

For the applications that send usage to the ERP: CCaaS, CPaaS, VaaS and storage agents. The machine-readable contract is [usage-v1.openapi.yaml](usage-v1.openapi.yaml).

Base URL: `https://<erp-host>/api/v1/usage`

## Authentication

- Every call sends `Authorization: Bearer erp_<keyId>_<secret>`.
- A billing admin creates the key under **Potrošnja → API ključevi**. The key is shown once, so store it in the source application's secret store.
- A key belongs to one **source** (for example `ccaas-prod`), and it may be limited to some meters.
- The tenant comes from the key. Nothing in the request can choose it.
- To rotate a key:
  1. create a new key;
  2. deploy it to the source;
  3. revoke the old key.

A wrong, expired or revoked key gets `401 invalid_api_key`. The answer is the same in every case, so a caller cannot tell which one it was.

**Limits:**
- 600 requests a minute per key; over that, you get `429 rate_limited` with `retryAfterSeconds`;
- 500 records per call;
- a 1 MB body.

## Records

| Field | Required | Notes |
|---|---|---|
| `eventId` | yes | Stable ID from the source, unique per source. Sending it again never bills twice |
| `accountId` | yes | The billing account code agreed with the ERP (e.g. `K-00001`) |
| `meterCode` | yes | e.g. `vaas.requests`. `GET /meters` lists the meters this key may send |
| `occurredAt` | events | ISO 8601 with a time zone, e.g. `2026-11-05T14:03:00Z`. Usage is billed by its **Zagreb** calendar day |
| `effectiveFrom` | snapshots | When the quantity took effect. It holds until the next snapshot |
| `quantity` | yes | Decimal string (`"12"`, `"0.5"`). Negative only in a reversal |
| `unit` | yes | Must be the meter's unit (UN/ECE code, e.g. `C62`, `MIN`) |
| `dimensions` | per meter | e.g. `{"ai_service": "sentiment"}`. VaaS needs `ai_service`, which selects the price |
| `externalReference` | no | Free text kept as evidence |
| `reversesEventId` | no | Corrects an earlier event: same account, meter and dimensions, negative quantity |
| `source` | no | If you send it, it must match the key's source |

## Calls

- `POST /events` — consumption events: requests, minutes, messages.
- `POST /snapshots` — quantity levels: seats, channels, storage.
- `?dryRun=true` checks the records and stores nothing.
- `GET /records/{eventId}` returns the stored outcome of one record.
- `GET /meters` lists the meters this key may send.

Example:

```http
POST /api/v1/usage/events
Authorization: Bearer erp_k3j2h1g0f9e8_...
Content-Type: application/json

{"records": [
  {"eventId": "req-7781", "accountId": "K-00001", "meterCode": "vaas.requests",
   "occurredAt": "2026-11-05T14:03:00Z", "quantity": "1", "unit": "C62",
   "dimensions": {"ai_service": "sentiment"}}
]}
```

Answer (always `200` when the batch itself is well formed):

```json
{"correlationId": "5e90…", "dryRun": false,
 "summary": {"accepted": 1, "quarantined": 0, "rejected": 0, "duplicate": 0},
 "results": [{"eventId": "req-7781", "status": "accepted", "recordId": "…", "errors": []}]}
```

## Outcomes and error codes

- `accepted`: the record will be billed in the next invoice run.
- `duplicate`: this `eventId` arrived before with the same content. `originalStatus` gives the first answer.
- `quarantined`: the record is kept, but a person decides whether it is billed.
  - `period_invoiced`: the month is already invoiced.
  - `late_arrival`: the record is older than the meter's window (default 35 days).
- `rejected`: the record is not billed. Fix the cause and resend with a **new** `eventId`. If the ERP setup was the cause, an operator can instead re-check the stored record.

| Code | Meaning |
|---|---|
| `invalid_schema` | A field is missing or has the wrong type |
| `invalid_timestamp`, `occurred_in_future` | Bad or future time |
| `meter_unknown`, `meter_retired`, `meter_not_allowed` | The meter does not exist, is retired, or this key may not send it |
| `wrong_endpoint` | A snapshot meter was sent to `/events`, or the other way round |
| `unit_mismatch` | The unit is not the meter's unit |
| `dimension_not_allowed`, `dimension_missing` | An unknown dimension was sent, or the price dimension is missing |
| `item_unmapped` | The meter, or this `ai_service`, has no price in the ERP yet |
| `account_unknown`, `account_closed` | The billing account code is unknown or closed |
| `invalid_quantity`, `quantity_out_of_bounds`, `negative_quantity` | The quantity is not a decimal, is over the per-record limit, or is negative outside a reversal |
| `reversal_unknown`, `reversal_mismatch`, `reversal_exceeds`, `reversal_not_for_snapshots` | A reversal that does not fit its original |
| `event_id_reused` | The same `eventId` was sent before with different content |
| `source_mismatch` | `source` differs from the key's source |
