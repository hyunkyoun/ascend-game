/**
 * The payments seam. A future payments webhook (see supabase/functions/payments-webhook/README.md
 * and docs/PAYMENTS.md) verifies the provider's signature and then calls grantEntitlement().
 * Referral rewards can call it with source 'referral'.
 *
 * Runtime-neutral: pass the service-role supabase-js client (anything with `.rpc`).
 */

export type Entitlement = 'archive';
export type EntitlementSource = 'purchase' | 'referral' | 'admin' | 'promo';

export interface GrantEntitlementInput {
  userId: string;
  entitlement: Entitlement;
  source: EntitlementSource;
  /** ISO timestamp, or null/undefined for "never expires". */
  expiresAt?: string | null;
  /** Provider id (e.g. Stripe checkout session / invoice id). Makes the grant idempotent. */
  externalRef?: string | null;
}

export interface EntitlementRow {
  id: string;
  user_id: string;
  entitlement: Entitlement;
  source: EntitlementSource;
  expires_at: string | null;
  external_ref: string | null;
  created_at: string;
  /** false when a row with the same (source, externalRef) already existed. */
  created: boolean;
}

export interface RpcClient {
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

/**
 * Grants an entitlement through the `grant_entitlement` SQL function (service role only).
 * Idempotent on (source, externalRef): webhook retries return the existing row.
 * Without an externalRef every call inserts a new row.
 */
export async function grantEntitlement(admin: RpcClient, input: GrantEntitlementInput): Promise<EntitlementRow> {
  const { data, error } = await admin.rpc('grant_entitlement', {
    p_user: input.userId,
    p_entitlement: input.entitlement,
    p_source: input.source,
    p_expires_at: input.expiresAt ?? null,
    p_external_ref: input.externalRef ?? null,
  });
  if (error) throw new Error(`grant_entitlement failed: ${error.message}`);
  return data as EntitlementRow;
}

/** Expires the entitlement(s) granted with this (source, externalRef), e.g. after a refund. */
export async function revokeEntitlement(admin: RpcClient, source: EntitlementSource, externalRef: string): Promise<number> {
  const { data, error } = await admin.rpc('revoke_entitlement', { p_source: source, p_external_ref: externalRef });
  if (error) throw new Error(`revoke_entitlement failed: ${error.message}`);
  return Number(data ?? 0);
}
