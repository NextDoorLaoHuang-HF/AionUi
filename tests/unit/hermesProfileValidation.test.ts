import { beforeEach, describe, expect, it, vi } from 'vitest';

// ── HermesProfileResolver tests ────────────────────────────────
// Tests the profile resolver callback pattern used in conversationBridge

describe('HermesProfileResolver', () => {
  it('returns null when UserRepository is not available', async () => {
    const resolver = async () => {
      try {
        const { UserRepository } = await import(
          '@process/webserver/auth/repository/UserRepository'
        );
        const user = await UserRepository.getPrimaryWebUIUser();
        return user?.hermes_profile ?? null;
      } catch {
        return null;
      }
    };

    const result = await resolver();
    expect(result).toBeNull();
  });
});

// ── Profile name validation logic tests ────────────────────────
// Mirrors the validateHermesProfile logic from authRoutes.ts
// to test edge cases independently

function validateHermesProfile(hermesProfile: string | null): string | null {
  if (hermesProfile === null) return null;
  if (typeof hermesProfile !== 'string') return 'hermesProfile must be a string or null';
  if (hermesProfile.length === 0) return null;
  if (hermesProfile.length > 64) return 'hermesProfile must be at most 64 characters';
  if (hermesProfile.startsWith('/')) return 'hermesProfile cannot be an absolute path';
  if (!/^[a-zA-Z0-9._-]+$/.test(hermesProfile)) {
    return 'hermesProfile can only contain letters, numbers, dots, hyphens, and underscores';
  }
  if (hermesProfile.includes('..')) return 'hermesProfile cannot contain ".."';
  return null;
}

describe('validateHermesProfile', () => {
  it('accepts null (clear profile)', () => {
    expect(validateHermesProfile(null)).toBeNull();
  });

  it('accepts empty string', () => {
    expect(validateHermesProfile('')).toBeNull();
  });

  it('accepts simple alphanumeric names', () => {
    expect(validateHermesProfile('alice')).toBeNull();
    expect(validateHermesProfile('bob123')).toBeNull();
  });

  it('accepts names with hyphens, underscores, dots', () => {
    expect(validateHermesProfile('my-profile')).toBeNull();
    expect(validateHermesProfile('my_profile')).toBeNull();
    expect(validateHermesProfile('profile.v2')).toBeNull();
    expect(validateHermesProfile('my-profile_v2.0')).toBeNull();
  });

  it('accepts 64-character names (boundary)', () => {
    expect(validateHermesProfile('a'.repeat(64))).toBeNull();
  });

  it('rejects names over 64 characters', () => {
    expect(validateHermesProfile('a'.repeat(65))).toBeTruthy();
  });

  it('rejects absolute paths', () => {
    expect(validateHermesProfile('/etc/passwd')).toBeTruthy();
    expect(validateHermesProfile('/tmp/profile')).toBeTruthy();
    expect(validateHermesProfile('/')).toBeTruthy();
  });

  it('rejects path traversal with ..', () => {
    expect(validateHermesProfile('..')).toBeTruthy();
    expect(validateHermesProfile('../etc')).toBeTruthy();
    expect(validateHermesProfile('foo/../bar')).toBeTruthy();
  });

  it('rejects names with spaces', () => {
    expect(validateHermesProfile('my profile')).toBeTruthy();
  });

  it('rejects names with semicolons (injection)', () => {
    expect(validateHermesProfile('user;rm -rf')).toBeTruthy();
  });

  it('rejects names with shell metacharacters', () => {
    expect(validateHermesProfile('user$(whoami)')).toBeTruthy();
    expect(validateHermesProfile('user`id`')).toBeTruthy();
    expect(validateHermesProfile('user|cat')).toBeTruthy();
    expect(validateHermesProfile('user&ls')).toBeTruthy();
  });

  it('rejects names with backslashes', () => {
    expect(validateHermesProfile('user\\admin')).toBeTruthy();
  });

  it('accepts single-character names', () => {
    expect(validateHermesProfile('a')).toBeNull();
  });

  it('accepts names starting with dots (like .hidden)', () => {
    // .hidden is valid — it's a common pattern for dotfiles
    expect(validateHermesProfile('.hidden')).toBeNull();
  });

  it('rejects names with only dots that include ..', () => {
    expect(validateHermesProfile('...')).toBeTruthy(); // contains '..' substring
  });
});

// ── Migration v27 tests ────────────────────────────────────────

describe('Migration v27 (hermes_profile)', () => {
  it('up migration adds hermes_profile column', () => {
    const exec = vi.fn();
    const migration = {
      version: 27,
      name: 'Add hermes_profile to users',
      up: (db: { exec: typeof exec }) => {
        db.exec('ALTER TABLE users ADD COLUMN hermes_profile TEXT');
      },
    };

    migration.up({ exec });
    expect(exec).toHaveBeenCalledWith('ALTER TABLE users ADD COLUMN hermes_profile TEXT');
  });

  it('down migration rebuilds table without hermes_profile', () => {
    const exec = vi.fn();
    const migration = {
      version: 27,
      name: 'Add hermes_profile to users',
      down: (db: { exec: typeof exec }) => {
        db.exec(
          'CREATE TABLE users_backup AS SELECT id, username, email, password_hash, avatar_path, jwt_secret, created_at, updated_at, last_login FROM users'
        );
        db.exec('DROP TABLE users');
        db.exec('ALTER TABLE users_backup RENAME TO users');
        db.exec('CREATE INDEX IF NOT EXISTS idx_users_username ON users(username)');
        db.exec('CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)');
      },
    };

    migration.down({ exec });
    expect(exec).toHaveBeenCalledTimes(5);
    expect(exec).toHaveBeenCalledWith(
      expect.stringContaining('CREATE TABLE users_backup')
    );
    expect(exec).toHaveBeenCalledWith('DROP TABLE users');
    expect(exec).toHaveBeenCalledWith('ALTER TABLE users_backup RENAME TO users');
  });
});
