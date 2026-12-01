
import { supabaseAdmin } from './supabase';

export type AssessmentType = 'daily' | 'mock' | 'practice';

export type AssessmentConfig = {
  questions: number;
  time_limit_minutes: number;
  reading_minutes: number;
};

// Defaults from the capstone paper: three daily practice questions and a
// twenty-essay mock Bar Examination. Admins can change these in Settings.
export const DEFAULT_ASSESSMENT_CONFIG: Record<AssessmentType, AssessmentConfig> = {
  daily: { questions: 3, time_limit_minutes: 60, reading_minutes: 5 },
  mock: { questions: 20, time_limit_minutes: 240, reading_minutes: 15 },
  practice: { questions: 5, time_limit_minutes: 90, reading_minutes: 5 },
};

export async function getAssessmentConfig(): Promise<Record<AssessmentType, AssessmentConfig>> {
  const { data } = await supabaseAdmin
    .from('bb_settings_tbl')
    .select('setting_key, setting_value')
    .like('setting_key', 'assessment.%');

  const config = structuredClone(DEFAULT_ASSESSMENT_CONFIG);

  for (const row of data || []) {
    const type = row.setting_key.replace('assessment.', '') as AssessmentType;
    if (config[type]) config[type] = { ...config[type], ...(row.setting_value as AssessmentConfig) };
  }

  return config;
}

export async function saveAssessmentConfig(type: AssessmentType, value: AssessmentConfig, userId: string) {
  const { error } = await supabaseAdmin.from('bb_settings_tbl').upsert({
    setting_key: `assessment.${type}`,
    setting_value: value,
    updated_by: userId,
    updated_at: new Date().toISOString(),
  });

  if (error) throw error;
}

// Settings → Notifications: each user's email preferences, stored as
// notifications.<user_id> = { key: true/false }. Unset keys mean "on".
export type NotificationPrefs = Record<string, boolean>;

export async function getNotificationPrefs(userId: string): Promise<NotificationPrefs> {
  const { data } = await supabaseAdmin.from('bb_settings_tbl').select('setting_value').eq('setting_key', `notifications.${userId}`).maybeSingle();
  return (data?.setting_value as NotificationPrefs) || {};
}

export async function saveNotificationPrefs(userId: string, prefs: NotificationPrefs) {
  const { error } = await supabaseAdmin.from('bb_settings_tbl').upsert({
    setting_key: `notifications.${userId}`,
    setting_value: prefs,
    updated_by: userId,
    updated_at: new Date().toISOString(),
  });
  if (error) throw error;
}

// Mock Bar unlock rule: a reviewee unlocks the per-day Mock Bar Examinations
// on reaching this level OR this learning streak (whichever comes first).
export type MockUnlockRule = { level: number; streak_days: number };
export const DEFAULT_MOCK_UNLOCK: MockUnlockRule = { level: 4, streak_days: 30 };

export async function getMockUnlockRule(): Promise<MockUnlockRule> {
  const { data } = await supabaseAdmin.from('bb_settings_tbl').select('setting_value').eq('setting_key', 'mock.unlock').maybeSingle();
  return { ...DEFAULT_MOCK_UNLOCK, ...((data?.setting_value as Partial<MockUnlockRule>) || {}) };
}

export async function saveMockUnlockRule(value: MockUnlockRule, userId: string) {
  const { error } = await supabaseAdmin.from('bb_settings_tbl').upsert({
    setting_key: 'mock.unlock',
    setting_value: value,
    updated_by: userId,
    updated_at: new Date().toISOString(),
  });
  if (error) throw error;
}

// Settings → System Preferences (Super Admin): platform-wide values stored as
// system.preferences. Maintenance Mode blocks every role except Super Admin,
// both at sign-in (lib/loginLockout.ts) and on every API call (lib/auth.ts).
export const TIME_ZONES = ['Asia/Manila (UTC+8)', 'UTC', 'America/Los_Angeles (UTC-8)', 'America/New_York (UTC-5)'];

export type SystemPreferences = {
  platformName: string;
  systemEmail: string;
  timeZone: string;
  maintenanceMode: boolean;
};

export const DEFAULT_SYSTEM_PREFERENCES: SystemPreferences = {
  platformName: 'BarBuddy',
  systemEmail: 'thebarbuddysystem.ph@gmail.com',
  timeZone: TIME_ZONES[0],
  maintenanceMode: false,
};

export const MAINTENANCE_MESSAGE = 'BarBuddy is under maintenance. Please try again later.';

// Maintenance Mode is checked on every request, so it is cached briefly;
// turning it on or off takes effect within this long on every server
const MAINTENANCE_CACHE_MS = 15_000;
let maintenanceCache: { value: boolean; at: number } | null = null;

export async function getSystemPreferences(): Promise<SystemPreferences> {
  const { data, error } = await supabaseAdmin.from('bb_settings_tbl').select('setting_value').eq('setting_key', 'system.preferences').maybeSingle();
  if (error) throw error;
  const prefs = { ...DEFAULT_SYSTEM_PREFERENCES, ...((data?.setting_value as Partial<SystemPreferences>) || {}) };
  maintenanceCache = { value: prefs.maintenanceMode === true, at: Date.now() };
  return prefs;
}

export async function saveSystemPreferences(value: SystemPreferences, userId: string) {
  const { error } = await supabaseAdmin.from('bb_settings_tbl').upsert({
    setting_key: 'system.preferences',
    setting_value: value,
    updated_by: userId,
    updated_at: new Date().toISOString(),
  });
  if (error) throw error;
  maintenanceCache = { value: value.maintenanceMode, at: Date.now() };
}

// If the setting can't be read, BarBuddy stays open rather than locking
// everyone out
export async function maintenanceModeOn() {
  if (maintenanceCache && Date.now() - maintenanceCache.at < MAINTENANCE_CACHE_MS) return maintenanceCache.value;
  try {
    return (await getSystemPreferences()).maintenanceMode;
  } catch (error: any) {
    console.error('Maintenance Mode not checked:', error?.message || error);
    return false;
  }
}
