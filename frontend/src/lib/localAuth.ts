import type { AuthUserProfile } from '../types';
import { readStorageJson, removeStorageKey, STORAGE_KEYS, writeStorageJson } from './storage';

interface LocalAccountRecord {
  id: string;
  fullName: string;
  email: string;
  passwordHash: string;
  createdAt: number;
}

async function hashPassword(password: string): Promise<string> {
  const input = `studysgk_salt_v1:${password}`;
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const bytes = new TextEncoder().encode(input);
    const digest = await subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Deterministic fallback hash when WebCrypto subtle is unavailable
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `fb_${(h >>> 0).toString(16)}`;
}

export function hasAnyLocalAccount(): boolean {
  const accounts = readStorageJson<LocalAccountRecord[]>(STORAGE_KEYS.LOCAL_ACCOUNTS, []);
  return accounts.length > 0;
}

export function getSavedLocalSession(): AuthUserProfile | null {
  const session = readStorageJson<AuthUserProfile | null>(STORAGE_KEYS.ACTIVE_SESSION, null);
  if (!session || !session.id || !session.email) return null;
  return session;
}

export function clearLocalSession(): void {
  removeStorageKey(STORAGE_KEYS.ACTIVE_SESSION);
}

export async function registerLocalAccount(
  fullName: string,
  email: string,
  password: string
): Promise<AuthUserProfile> {
  const normEmail = email.trim().toLowerCase();
  const cleanName = fullName.trim() || normEmail.split('@')[0];
  if (!normEmail || !normEmail.includes('@')) {
    throw new Error('Vui lòng nhập địa chỉ email hợp lệ.');
  }
  if (password.length < 6) {
    throw new Error('Mật khẩu phải có ít nhất 6 ký tự.');
  }

  const accounts = readStorageJson<LocalAccountRecord[]>(STORAGE_KEYS.LOCAL_ACCOUNTS, []);
  if (accounts.some((acc) => acc.email === normEmail)) {
    throw new Error('Email này đã được đăng ký. Hãy chuyển sang tab Đăng nhập.');
  }

  const passwordHash = await hashPassword(password);
  const newAcc: LocalAccountRecord = {
    id: `local_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    fullName: cleanName,
    email: normEmail,
    passwordHash,
    createdAt: Date.now(),
  };

  writeStorageJson(STORAGE_KEYS.LOCAL_ACCOUNTS, [...accounts, newAcc]);
  const profile: AuthUserProfile = {
    id: newAcc.id,
    email: newAcc.email,
    fullName: newAcc.fullName,
  };
  writeStorageJson(STORAGE_KEYS.ACTIVE_SESSION, profile);
  return profile;
}

export async function loginLocalAccount(
  email: string,
  password: string
): Promise<AuthUserProfile> {
  const normEmail = email.trim().toLowerCase();
  const accounts = readStorageJson<LocalAccountRecord[]>(STORAGE_KEYS.LOCAL_ACCOUNTS, []);
  const found = accounts.find((acc) => acc.email === normEmail);
  if (!found) {
    throw new Error('Không tìm thấy tài khoản với email này. Hãy kiểm tra lại hoặc Đăng ký mới.');
  }

  const passwordHash = await hashPassword(password);
  if (found.passwordHash !== passwordHash) {
    throw new Error('Mật khẩu chưa chính xác. Vui lòng thử lại.');
  }

  const profile: AuthUserProfile = {
    id: found.id,
    email: found.email,
    fullName: found.fullName,
  };
  writeStorageJson(STORAGE_KEYS.ACTIVE_SESSION, profile);
  return profile;
}
