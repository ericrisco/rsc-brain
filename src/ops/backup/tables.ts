// What a copy holds (plan §3.3, risk 2): every table of the schema is either here, with every column that is
// not generated, or in SKIP with the reason it is left out. test/ops/backup.test.ts compares both lists with
// the database after every migration, so a new table or column cannot be lost from copies in silence.
//
// The order is the order a restore loads them: a table comes after every table it points to, except the links
// named in LOAD_ORDER_EXCEPTIONS. A restore loads rows in batches, so a row may still come before the row it points to
// (in its own table, or across one of those exceptions): restore.ts checks every link at the end of loading, inside its
// transaction, and puts each back as it was. Rows go out in key order, so two copies of the same data are the same
// text.
export type BackupTable = { name: string; columns: string[]; order: string[] }

const t = (name: string, columns: string, order = 'id'): BackupTable => ({
  name,
  columns: columns.split(/\s+/).filter(Boolean),
  order: order.split(/\s+/),
})

export const BACKUP_TABLES: readonly BackupTable[] = [
  t(
    'installation',
    `id name public_url setup_done_at key_epoch curators_invite mail rate_limit logo logo_type logo_sha256
     logo_updated_at factory_url mail_password_version maintenance_until maintenance_reason memory_since
     mail_server_by mail_server_at`,
  ),
  t(
    'accounts',
    `id kind email name is_admin can_create_brains can_invite status created_at password_hash totp_secret
     totp_pending totp_last_step removed_at away_from away_until admin_until confirmed_email emails_off
     email_unsure`,
  ),
  t(
    'brains',
    `id slug name description purpose status pending_curator_email created_by created_at updated_at wiki_purges
     imported_at imported_from`,
  ),
  t('oauth_clients', 'client_id kind name redirect_uris fetched_at created_at', 'client_id'),
  t(
    'oauth_grants',
    `id client_id client_name redirect_host account_id brain_ids perm refresh_hash epoch created_at last_used_at
     expires_max revoked_at all_brains`,
  ),
  t(
    'credentials',
    `id account_id kind name secret_hash last4 perm all_brains brain_ids write_brain_id read_brain_ids ref agent
     on_behalf_id parent_id created_at expires_at revoked_at last_used_at epoch last_client expiry_noticed_at
     grant_id run_ref work`,
  ),
  t(
    'sessions',
    `id brain_id account_id credential_id bound purpose ref day status summary_entry_id opened_at
     last_activity_at closed_at client run_ref work evidence_key declared`,
  ),
  t(
    'sleeps',
    `id brain_id session_id account_id credential_id key_id key_name state opened_at ends_at ended_at page_ids shown
     left_note undone_at undone_by stopped_by kind`,
  ),
  t('cleanup_refusals', 'brain_id account_id at', 'brain_id account_id'),
  t(
    'cleanup_permits',
    'id brain_id sleep_id account_id key_id list_id request at purges how scope words seen_in',
  ),
  t(
    'cleanup_permit_items',
    'permit_id kind target_id version pages older outcome',
    'permit_id kind target_id',
  ),
  t(
    'sleep_state',
    `brain_id since last_closed_at last_sleep_id seen due_since due_why checked_at health_new health_at
     keeper_account_id keeper_at`,
    'brain_id',
  ),
  t(
    'entries',
    `id brain_id session_id type topic title content applies_to tags refs author_id credential_id on_behalf_id
     stamped_ref revision repeat_count norm_hash pinned review_after expires_at state forgotten_by
     forgotten_reason forgotten_at purged_by purged_reason purged_at superseded_by compiled created_at updated_at
     client lapse_from near_hash ev_for ev_against ev_against_error ev_used ev_misleading
     undone_at`,
  ),
  t(
    'entry_declarations',
    'entry_id revision account_id credential_id session_id used at',
    'entry_id revision credential_id session_id',
  ),
  t(
    'entry_revisions',
    `entry_id revision type title content applies_to tags refs author_id credential_id on_behalf_id stamped_ref
     created_at session_id`,
    'entry_id revision',
  ),
  t(
    'relations',
    'id brain_id from_id to_id kind status reason created_by credential_id created_at decided_at sleep_id',
  ),
  t('entry_suspects', 'brain_id a b rev_a rev_b score why left_at', 'a b'),
  t(
    'proposals',
    `id brain_id title reason author_id credential_id agent status supersedes_id superseded_by collected comment
     decided_by decided_at last_error created_at purged_by purged_at purged_reason maintenance sleep_id`,
  ),
  t(
    'proposal_ops',
    `proposal_id idx op status corrected_by base_reviewed_by applied_page applied_revision hold_reason
     stale_current`,
    'proposal_id idx',
  ),
  t(
    'pages',
    `id brain_id address type title summary body tags status superseded_by revision created_at updated_at protected
     protected_by protected_at agent_reviewed_revision agent_reviewed_by agent_reviewed_key
     agent_reviewed_reason agent_reviewed_at ev_for ev_against ev_against_error ev_used ev_misleading`,
  ),
  t('page_addresses', 'brain_id address page_id created_at', 'brain_id address'),
  t(
    'page_revisions',
    `page_id revision address type title summary body tags status sources links kind author_id credential_id
     proposal_id op_index corrected base_reviewed note created_at purged_by purged_at purged_reason reason
     restores`,
    'page_id revision',
  ),
  t('page_links', 'brain_id from_page kind to_page to_address', 'brain_id from_page kind to_address'),
  t('page_sources', 'page_id entry_id url title', 'page_id entry_id url'),
  t('memberships', 'brain_id account_id role created_at notify_proposals', 'brain_id account_id'),
  t('wiki_writers', 'brain_id key_id granted_by granted_at', 'brain_id key_id'),
  t(
    'wiki_debates',
    'brain_id page_a page_b acknowledged_by acknowledged_at reason key_name',
    'brain_id page_a page_b',
  ),
  t(
    'wiki_health_ok',
    'brain_id kind page_id other_page to_address entry_id chars titles reason marked_by marked_at covers key_name',
    'brain_id kind page_id other_page to_address entry_id key_name',
  ),
  t(
    'wiki_health_ended',
    `id brain_id kind page_id other_page to_address entry_id reason marked_by marked_at key_name why ended_by
     ended_key ended_at`,
  ),
  t(
    'wiki_health_undone',
    'id brain_id kind page_id other_page to_address entry_id comment undone_by undone_at since',
  ),
  t('wiki_health_shown', 'brain_id shown_at keys small sleep', 'brain_id shown_at'),
  t(
    'wiki_cleanup',
    'brain_id checked_at checked_plain_at looked_at looked_by key_name note left_keys',
    'brain_id',
  ),
  t(
    'invitations',
    `id email token_hash grants is_admin can_create_brains invited_by created_at expires_at used_at revoked_at
     account_id resent_at admin_by create_by left_out link_by`,
  ),
  t(
    'password_resets',
    'token_hash account_id created_by created_at expires_at used_at recovers',
    'token_hash',
  ),
  t('oauth_used_refresh', 'hash grant_id used_at', 'hash'),
  t('notices', 'id account_id at kind brain_id text read_at'),
  t('events', 'id brain_id at kind account_id credential_id ref target_id label query result_ids seq client'),
  t('trail', 'id brain_id at account_id credential_id ref kind query result_ids session_id'),
  t(
    'trail_items',
    'trail_id position brain_id account_id session_id at item_kind item_id item_type via origin shown',
    'trail_id position',
  ),
  t('trail_counts', 'brain_id target_id reads searches contexts until served shown', 'brain_id target_id'),
  t(
    'evidence',
    `id brain_id item_kind item_id fact side weight error evidence_key session_id account_id credential_id day note
     cause retracts at`,
  ),
  t(
    'evidence_slots',
    'account_id item_id day lane brain_id state unused_line',
    'account_id item_id day lane',
  ),
  t(
    'evidence_guards',
    'evidence_key item_id lane brain_id state unused_line used_at',
    'evidence_key item_id lane',
  ),
  t('session_marks', 'evidence_key item_id mark brain_id at', 'evidence_key item_id mark'),
  t('session_writes', 'brain_id evidence_key item_id', 'brain_id evidence_key item_id'),
  t(
    'session_items',
    'session_id item_id brain_id item_kind item_type via origin used closed_at week',
    'session_id item_id',
  ),
  t('memory_alerts', 'brain_id silence_at', 'brain_id'),
  t(
    'wiki_log',
    'id brain_id at actor_id kind proposal_id summary pages reason credential_id key_name maintenance change_id',
  ),
  t(
    'wiki_changes',
    `id brain_id log_id proposal_id actor_id credential_id key_name ref session_id created_at state decided_by
     decided_at comment undo_log_id correction_id agent_reviewed_by agent_reviewed_key agent_reviewed_reason
     agent_reviewed_at sleep_id sleep_order`,
  ),
  t(
    'cleanup_marks',
    'brain_id change_id gone goes page_a page_b acknowledged_by acknowledged_at reason key_name',
    'change_id gone page_a page_b',
  ),
  t('cleanup_protection', 'brain_id change_id page_id on protected_by protected_at', 'change_id page_id'),
  t(
    'wiki_change_parts',
    `change_id part op_index page_id created revision_before revision_after address_before address_after status_before
     superseded_by_before addresses_before addresses_added links_in_before sources_added state undone_by_person
     undo_revision links_in_after status_after superseded_by_after addresses_after links_out_after links_out_before`,
    'change_id part',
  ),
  t('undone_sources', 'brain_id entry_id change_id part page_id at', 'entry_id change_id part'),
  t(
    'wiki_settings',
    `brain_id guide map_intro stale_days long_chars maintenance_every approvals_since usage_note meaning_excluded
     write_mode entry_lifetimes sleep_enabled sleep_hours sleep_entries cleanup_enabled`,
    'brain_id',
  ),
  t(
    'meaning_settings',
    `id enabled provider model accepted_by accepted_at changed_at openai_key openai_key_last4 ollama_url
     destination off_reason`,
  ),
  t(
    'meaning_vectors',
    'kind target_id piece pieces brain_id provider model text_hash vec updated_at',
    'kind target_id piece',
  ),
  t('meaning_failures', 'kind target_id brain_id attempts at', 'kind target_id'),
  t('repo_links', 'url_key brain_id added_by created_at', 'url_key brain_id'),
  t('audit', 'id at actor_id credential_id action brain_id target outcome detail'),
  t('mail_log', 'id at to_addr kind status error'),
]

// Left out of copies, each with why. A restore starts with these empty.
export const SKIP: Readonly<Record<string, string>> = {
  schema_migrations:
    'The header of the copy lists the migrations it was made at; a restore migrates up to that list, then on.',
  oauth_codes:
    'Single-use sign-in codes of the standard sign-in that live for minutes; a restore ends every key anyway.',
  login_brakes:
    'Counters of failed sign-ins that slow down guessing; they reset on their own and mean nothing elsewhere.',
  entry_bands: 'Worked out from the words of the entries; the sweep of the server works them out again.',
  entry_sketches: 'Which entries were compared; those a restore puts in wait to be compared, with a trigger.',
  cleanup_lists: 'What each key was shown of what is blocked, for 2 hours at most; a restore ends the keys.',
  request_keys:
    'Receipts that make a retried write answer the same for minutes; a restore ends the keys they belong to.',
}

// Links between tables that point both ways, so no order loads both at once: a restore checks links only once every
// table is in.
export const LOAD_ORDER_EXCEPTIONS: ReadonlyArray<{ child: string; parent: string; column: string }> = [
  // A session points to the entry that summarises it; an entry points to its session.
  { child: 'sessions', parent: 'entries', column: 'summary_entry_id' },
]
