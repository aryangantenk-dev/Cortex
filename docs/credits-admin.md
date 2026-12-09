# Cortex credit administration

## Credit rules

- A guest identity receives **2 credits** once per guest cookie.
- A signed-in Google account receives a **one-time 500-credit bonus**. Accounts created before the credit feature receive it the first time they load their balance.
- Chat usage is charged at **1 credit per 3,000 tokens**, proportionally and rounded to 0.001 credit.
- Image generation is charged **5 credits per successful image**.
- There is no online checkout or top-up flow. Credits are added by an administrator.

## Authorize administrators

Set the server-only Vercel environment variable `CREDIT_ADMIN_EMAILS` to a comma-separated list of administrator Google sign-in emails, for example:

```text
CREDIT_ADMIN_EMAILS=owner@example.com,ops@example.com
```

The allowlist is normalized to lowercase. Do not expose this value to client-side code. Apply it to the Production environment and redeploy before using the admin endpoint. The endpoint is closed to all accounts when the variable is unset.

## Add credits

While signed in with an allowlisted account, send a same-origin `POST /api/admin/credits` request:

```js
const response = await fetch("/api/admin/credits", {
  method: "POST",
  credentials: "same-origin",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    email: "customer@example.com",
    amount: 100,
    reason: "Support adjustment",
    operationId: crypto.randomUUID(),
  }),
});

const result = await response.json();
if (!response.ok) throw new Error(result.error || "Credit adjustment failed");
console.log(result.balance, result.available);
```

Amounts may have up to 0.001-credit precision and cannot exceed 1,000,000 credits per adjustment. `operationId` is an idempotency key: reuse the same ID only to retry the exact same adjustment after an uncertain response. The account is created (and its one-time 500-credit bonus granted, if applicable) before the adjustment is applied.

## Storage and safeguards

The Supabase tables `cortex_credit_accounts`, `cortex_credit_reservations`, and `cortex_credit_ledger` are service-only with RLS enabled. All balance changes go through transactional, idempotent RPCs. Chat/image work reserves credits first; unused holds are released on settlement, failure, cancellation, or expiry. Repeated settlement and admin-adjustment IDs do not charge or grant twice.
