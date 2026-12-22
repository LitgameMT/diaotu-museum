import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { MuseumConfig } from '../types';

export interface SubmissionRecord {
  id: string;
  user_id: string | null;
  user_email: string;
  target_ym: string;
  event_id: string | null;
  title: string;
  caption: string;
  storage_path: string;
  file_ext: string;
  status: 'pending' | 'approved' | 'rejected';
  review_note: string;
  created_at: string;
  reviewed_at: string | null;
}

export const CURATOR_EMAIL = '1335179168@qq.com';

let cachedClient: SupabaseClient | null = null;
let cachedKey = '';

export function getSupabase(config: MuseumConfig | null): SupabaseClient | null {
  if (!config?.supabase?.enabled || !config.supabase.url || !config.supabase.anonKey) {
    return null;
  }
  const cacheSig = `${config.supabase.url}|${config.supabase.anonKey}`;
  if (cachedClient && cachedKey === cacheSig) return cachedClient;
  cachedClient = createClient(config.supabase.url, config.supabase.anonKey);
  cachedKey = cacheSig;
  return cachedClient;
}

export function getSubmissionPublicUrl(config: MuseumConfig, storagePath: string): string {
  const bucket = config.supabase.bucket || 'pending-submissions';
  const base = config.supabase.url.replace(/\/+$/, '');
  return `${base}/storage/v1/object/public/${bucket}/${storagePath}`;
}
