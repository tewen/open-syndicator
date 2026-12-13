// SPDX-License-Identifier: AGPL-3.0-only
import type { Sql } from "../src";

/**
 * Seed one row in every tenant table for an organization. Runs as the owner role (bypasses RLS)
 * so the isolation tests can then prove the app role cannot see across tenants.
 */
export async function seedOrg(owner: Sql, slug: string): Promise<{ orgId: string; userId: string }> {
  return owner.begin(async (tx) => {
    const [user] = await tx<{ id: string }[]>`
      INSERT INTO users (email, display_name) VALUES (${`admin@${slug}.test`}, ${slug + " admin"}) RETURNING id`;
    const [org] = await tx<{ id: string }[]>`
      INSERT INTO organizations (name, slug) VALUES (${slug}, ${slug}) RETURNING id`;
    const o = org!.id;
    const u = user!.id;
    await tx`INSERT INTO memberships (organization_id, user_id, role) VALUES (${o}, ${u}, 'gp_admin')`;
    const [contact] = await tx<{ id: string }[]>`
      INSERT INTO contacts (organization_id, first_name, last_name, email, status)
      VALUES (${o}, 'Pat', 'Investor', ${`pat@${slug}.test`}, 'investor') RETURNING id`;
    const [entity] = await tx<{ id: string }[]>`
      INSERT INTO investing_entities (organization_id, type, legal_name, tax_id_last4)
      VALUES (${o}, 'individual', 'Pat Investor', '1234') RETURNING id`;
    await tx`INSERT INTO contact_entity_roles (organization_id, contact_id, entity_id, role)
             VALUES (${o}, ${contact!.id}, ${entity!.id}, 'owner')`;
    const [fund] = await tx<{ id: string }[]>`
      INSERT INTO funds (organization_id, name) VALUES (${o}, 'Fund I') RETURNING id`;
    const [asset] = await tx<{ id: string }[]>`
      INSERT INTO assets (organization_id, fund_id, name) VALUES (${o}, ${fund!.id}, '123 Main St') RETURNING id`;
    await tx`INSERT INTO asset_valuations (organization_id, asset_id, as_of, value_cents)
             VALUES (${o}, ${asset!.id}, '2026-01-01', 100000000)`;
    await tx`INSERT INTO fund_navs (organization_id, fund_id, as_of, nav_cents) VALUES (${o}, ${fund!.id}, '2026-01-01', 90000000)`;
    const [cls] = await tx<{ id: string }[]>`
      INSERT INTO equity_classes (organization_id, fund_id, name, unit_price_cents, class_ownership_pct)
      VALUES (${o}, ${fund!.id}, 'Class A', 100, 1) RETURNING id`;
    const [offering] = await tx<{ id: string }[]>`
      INSERT INTO offerings (organization_id, fund_id, slug, name) VALUES (${o}, ${fund!.id}, 'main', 'Main Raise') RETURNING id`;
    await tx`INSERT INTO offering_access (organization_id, offering_id, contact_id) VALUES (${o}, ${offering!.id}, ${contact!.id})`;
    const [commitment] = await tx<{ id: string }[]>`
      INSERT INTO commitments (organization_id, offering_id, contact_id, entity_id, class_id, amount_cents, type)
      VALUES (${o}, ${offering!.id}, ${contact!.id}, ${entity!.id}, ${cls!.id}, 10000000, 'hard') RETURNING id`;
    const [sub] = await tx<{ id: string }[]>`
      INSERT INTO subscriptions (organization_id, commitment_id, status) VALUES (${o}, ${commitment!.id}, 'accepted') RETURNING id`;
    await tx`INSERT INTO signatures (organization_id, subscription_id, signer_user_id, signer_role, signer_name,
               consent_text, consented_at, document_sha256)
             VALUES (${o}, ${sub!.id}, ${u}, 'lp', 'Pat Investor', 'I agree', now(), '\\x00')`;
    const [pos] = await tx<{ id: string }[]>`
      INSERT INTO positions (organization_id, fund_id, class_id, entity_id, units, commitment_cents, contributed_cents, effective_date)
      VALUES (${o}, ${fund!.id}, ${cls!.id}, ${entity!.id}, 100000, 10000000, 10000000, '2025-01-01') RETURNING id`;
    await tx`INSERT INTO position_ledger_entries (organization_id, position_id, kind, effective_date, amount_cents)
             VALUES (${o}, ${pos!.id}, 'contribution', '2025-01-01', 10000000)`;
    const [call] = await tx<{ id: string }[]>`
      INSERT INTO capital_calls (organization_id, fund_id, mode, pct, due_date) VALUES (${o}, ${fund!.id}, 'pct_of_unfunded', 0.25, '2026-02-01') RETURNING id`;
    await tx`INSERT INTO capital_call_lines (organization_id, capital_call_id, position_id, amount_cents) VALUES (${o}, ${call!.id}, ${pos!.id}, 0)`;
    const [plan] = await tx<{ id: string }[]>`
      INSERT INTO waterfall_plans (organization_id, fund_id, version, name, tiers_json) VALUES (${o}, ${fund!.id}, 1, 'Default', '[]') RETURNING id`;
    const [dist] = await tx<{ id: string }[]>`
      INSERT INTO distributions (organization_id, fund_id, plan_id, distribution_date, total_cents)
      VALUES (${o}, ${fund!.id}, ${plan!.id}, '2026-01-01', 100) RETURNING id`;
    await tx`INSERT INTO distribution_line_items (organization_id, distribution_id, position_id, participant, tier_id, kind, amount_cents)
             VALUES (${o}, ${dist!.id}, ${pos!.id}, ${pos!.id}, 'roc', 'return_of_capital', 100)`;
    await tx`INSERT INTO distribution_bank_confirmations (organization_id, distribution_id, entity_id, routing_number,
               account_type, account_last4, account_enc, account_fingerprint, confirmed_by, confirmed_as, usable_after)
             VALUES (${o}, ${dist!.id}, ${entity!.id}, '021000021', 'checking', '6789', '\\x00', '\\x00', ${u}, 'investor', now())`;
    const [bank] = await tx<{ id: string }[]>`
      INSERT INTO bank_account_refs (organization_id, entity_id, provider, provider_token, last4)
      VALUES (${o}, ${entity!.id}, 'test', 'tok_123', '6789') RETURNING id`;
    await tx`INSERT INTO payments (organization_id, direction, method, amount_cents, bank_account_ref_id)
             VALUES (${o}, 'outbound', 'ach', 100, ${bank!.id})`;
    await tx`INSERT INTO documents (organization_id, scope, category, title, storage_key, sha256)
             VALUES (${o}, 'org', 'report', 'Q1 report', 'k', '\\x00')`;
    const [comm] = await tx<{ id: string }[]>`
      INSERT INTO communications (organization_id, subject, body_markdown, audience_query)
      VALUES (${o}, 'Hello', 'Body', '{}') RETURNING id`;
    await tx`INSERT INTO communication_recipients (organization_id, communication_id, contact_id) VALUES (${o}, ${comm!.id}, ${contact!.id})`;
    const [ib] = await tx<{ id: string }[]>`
      INSERT INTO import_batches (organization_id, kind, file_sha256, dry_run) VALUES (${o}, 'contacts', '\\x00', true) RETURNING id`;
    await tx`INSERT INTO import_contact_updates (organization_id, import_batch_id, contact_id, previous, applied)
             VALUES (${o}, ${ib!.id}, ${contact!.id}, '{}', '{}')`;
    await tx`INSERT INTO invitations (organization_id, email, role, token_hash, expires_at)
             VALUES (${o}, 'invitee@example.test', 'lp_investor', uuid_send(gen_random_uuid()), now() + interval '1 day')`;
    await tx`INSERT INTO email_outbox (organization_id, to_email, template) VALUES (${o}, 'pat@example.test', 'test')`;
    const [k1b] = await tx<{ id: string }[]>`
      INSERT INTO k1_batches (organization_id, fund_id, tax_year, storage_key) VALUES (${o}, ${fund!.id}, 2025, 'k') RETURNING id`;
    await tx`INSERT INTO k1_batch_items (organization_id, batch_id, filename, storage_key, sha256, size_bytes, match_status)
             VALUES (${o}, ${k1b!.id}, 'a.pdf', 'k', '\\x00', 1, 'unmatched')`;
    await tx`INSERT INTO gp_promote_history (organization_id, fund_id, effective_date, amount_cents) VALUES (${o}, ${fund!.id}, '2025-12-31', 100)`;
    await tx`INSERT INTO report_jobs (organization_id, kind, format, params_json, requested_by) VALUES (${o}, 'cap_table', 'csv', '{}', ${u})`;
    await tx`INSERT INTO subscription_pdfs (organization_id, subscription_id, stage, content, content_sha256)
             VALUES (${o}, ${sub!.id}, 'signed', '{}', '\\x00')`;
    await tx`SELECT set_config('app.org_id', ${o}, true)`;
    await tx`INSERT INTO audit_log (organization_id, action, object_type) VALUES (${o}, 'create', 'organization')`;
    return { orgId: o, userId: u };
  });
}
