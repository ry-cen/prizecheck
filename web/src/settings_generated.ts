// Generated from FastAPI OpenAPI by scripts/generate_settings_client.py. Do not edit.
export type AccountSettings = { want_list_counting: 'all_at_once' | 'one_at_a_time'; revision: number };
export type SetWantListCounting = { want_list_counting: 'all_at_once' | 'one_at_a_time'; revision: number; idempotency_key: string };
export type Preferences = { preferences: Record<string, unknown>; revision: number };
export type SetPreferences = { changes: Record<string, unknown>; first_upload?: boolean; revision: number; idempotency_key: string };
export type WantListCounting = AccountSettings['want_list_counting'];

export class SettingsError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}
