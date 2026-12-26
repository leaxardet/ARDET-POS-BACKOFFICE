import { Router, type Response } from 'express';
import { getDb, withTransaction } from '../../db/database.ts';
import {
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  validateEmail,
  validatePasswordStrength,
  validateUsername,
  verifyPassword,
} from '../../lib/security.ts';
import { LoginRateLimiter } from '../../lib/rateLimit.ts';
import { recordAuditLog } from '../audit.ts';
import {
  loadUserWithEffectivePermissions,
  requireAuth,
  SESSION_COOKIE_NAME,
  type AuthRequest,
} from '../authMiddleware.ts';

export const authRouter = Router();

const SESSION_TTL_HOURS = 12;
const SESSION_TTL_SECONDS = SESSION_TTL_HOURS * 60 * 60;
const loginLimiter = new LoginRateLimiter(5, 5 * 60 * 1000);

function setSessionCookie(res: Response, token: string): void {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${SESSION_TTL_SECONDS}; HttpOnly; Secure; SameSite=None; Partitioned`,
  );
}

function clearSessionCookie(res: Response): void {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`,
  );
}

function createSessionForUser(userId: number): { token: string; expiresAt: string } {
  const db = getDb();
  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_HOURS * 60 * 60 * 1000).toISOString();

  const nowIso = now.toISOString();
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso);
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').run(
    tokenHash,
    userId,
    expiresAt,
    nowIso,
  );

  return { token, expiresAt };
}

authRouter.get('/bootstrap-status', (_req, res) => {
  try {
    const db = getDb();
    const row = db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
    res.json({ needsOwnerSetup: row.cnt === 0 });
  } catch (error) {
    console.error('Bootstrap status check failed:', error);
    res.status(500).json({ error: 'Gagal memeriksa status awal sistem.' });
  }
});

authRouter.post('/setup-owner', (req, res) => {
  try {
    const { fullName, username, email, password } = req.body ?? {};
    const cleanName = typeof fullName === 'string' ? fullName.trim() : '';
    const cleanUsername = typeof username === 'string' ? username.trim().toLowerCase() : '';
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const rawPassword = typeof password === 'string' ? password : '';

    if (cleanName.length < 2) {
      res.status(400).json({ error: 'Nama lengkap minimal 2 karakter.' });
      return;
    }

    const uCheck = validateUsername(cleanUsername);
    if (!uCheck.valid) {
      res.status(400).json({ error: uCheck.error });
      return;
    }

    const eCheck = validateEmail(cleanEmail);
    if (!eCheck.valid) {
      res.status(400).json({ error: eCheck.error });
      return;
    }

    const pCheck = validatePasswordStrength(rawPassword);
    if (!pCheck.valid) {
      res.status(400).json({ error: pCheck.error });
      return;
    }

    const db = getDb();
    const passwordHash = hashPassword(rawPassword);

    const createdUserId = withTransaction(db, () => {
      const existingCount = db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
      if (existingCount.cnt > 0) {
        throw new Error('ALREADY_BOOTSTRAPPED');
      }

      const ownerRole = db.prepare('SELECT id FROM roles WHERE code = ?').get('owner') as
        | { id: number }
        | undefined;
      if (!ownerRole) {
        throw new Error('Role owner tidak ditemukan.');
      }

      const now = new Date().toISOString();
      const insertRes = db
        .prepare(
          `INSERT INTO users (username, email, full_name, password_hash, role_id, is_active, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, NULL, ?, ?)`,
        )
        .run(cleanUsername, cleanEmail, cleanName, passwordHash, ownerRole.id, now, now);

      const newId = Number(insertRes.lastInsertRowid);

      db.prepare(
        `INSERT INTO user_roles (user_id, role_id, is_primary, assigned_by, assigned_at)
         VALUES (?, ?, 1, NULL, ?)`,
      ).run(newId, ownerRole.id, now);

      recordAuditLog(db, {
        actorId: newId,
        actorName: cleanName,
        actorRole: 'owner',
        action: 'OWNER_BOOTSTRAPPED',
        entityType: 'user',
        entityId: newId,
        summary: `Akun Owner pertama (${cleanUsername}) dibuat untuk outlet Gavii`,
        after: { username: cleanUsername, email: cleanEmail, role: 'owner' },
      });

      return newId;
    });

    const user = loadUserWithEffectivePermissions(db, createdUserId);
    const session = createSessionForUser(createdUserId);
    setSessionCookie(res, session.token);

    res.status(201).json({
      token: session.token,
      expiresAt: session.expiresAt,
      user,
    });
  } catch (error: unknown) {
    if (error instanceof Error && error.message === 'ALREADY_BOOTSTRAPPED') {
      res.status(409).json({ error: 'Akun Owner pertama sudah terdaftar. Silakan masuk melalui form login.' });
      return;
    }
    console.error('Owner bootstrap error:', error);
    res.status(500).json({ error: 'Gagal membuat akun Owner pertama.' });
  }
});

authRouter.post('/login', (req, res) => {
  try {
    const { identifier, password } = req.body ?? {};
    const cleanId = typeof identifier === 'string' ? identifier.trim().toLowerCase() : '';
    const rawPassword = typeof password === 'string' ? password : '';

    if (!cleanId || !rawPassword) {
      res.status(400).json({ error: 'Username/email dan kata sandi wajib diisi.' });
      return;
    }

    const rateKey = `${req.ip ?? 'unknown'}:${cleanId}`;
    const limitStatus = loginLimiter.check(rateKey);
    if (!limitStatus.allowed) {
      res.setHeader('Retry-After', String(limitStatus.retryAfterSeconds));
      res.status(429).json({
        error: `Terlalu banyak percobaan login gagal. Coba lagi dalam ${limitStatus.retryAfterSeconds} detik.`,
      });
      return;
    }

    const db = getDb();
    const userRow = db
      .prepare(
        `SELECT u.id, u.username, u.email, u.full_name, u.password_hash, u.is_active, r.code AS role_code
         FROM users u
         INNER JOIN roles r ON r.id = u.role_id
         WHERE LOWER(u.username) = ? OR LOWER(u.email) = ?`,
      )
      .get(cleanId, cleanId) as
      | {
          id: number;
          username: string;
          email: string;
          full_name: string;
          password_hash: string;
          is_active: number;
          role_code: string;
        }
      | undefined;

    if (!userRow || !verifyPassword(rawPassword, userRow.password_hash)) {
      loginLimiter.recordFailure(rateKey);
      recordAuditLog(db, {
        actorId: userRow?.id ?? null,
        actorName: userRow?.full_name ?? cleanId,
        actorRole: userRow?.role_code ?? 'unknown',
        action: 'LOGIN_FAILED',
        entityType: 'auth',
        entityId: cleanId,
        summary: `Percobaan login gagal untuk "${cleanId}"`,
      });
      res.status(401).json({ error: 'Username/email atau kata sandi salah.' });
      return;
    }

    if (userRow.is_active !== 1) {
      res.status(403).json({ error: 'Akun Anda sedang dinonaktifkan. Hubungi Owner atau Admin.' });
      return;
    }

    const user = loadUserWithEffectivePermissions(db, userRow.id);
    if (!user) {
      res.status(403).json({ error: 'Akun tidak dapat dimuat.' });
      return;
    }

    loginLimiter.reset(rateKey);
    const session = createSessionForUser(user.id);
    setSessionCookie(res, session.token);

    recordAuditLog(db, {
      actorId: user.id,
      actorName: user.fullName,
      actorRole: user.roleCode,
      action: 'LOGIN_SUCCESS',
      entityType: 'auth',
      entityId: user.id,
      summary: `${user.fullName} (${user.roleName}) masuk ke sistem`,
    });

    res.json({
      token: session.token,
      expiresAt: session.expiresAt,
      user,
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Terjadi kesalahan saat proses masuk.' });
  }
});

authRouter.post('/change-password', requireAuth, (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const { currentPassword, newPassword } = req.body ?? {};
    const rawCurrent = typeof currentPassword === 'string' ? currentPassword : '';
    const rawNew = typeof newPassword === 'string' ? newPassword : '';

    if (!rawCurrent || !rawNew) {
      res.status(400).json({ error: 'Kata sandi saat ini dan kata sandi baru wajib diisi.' });
      return;
    }

    const pCheck = validatePasswordStrength(rawNew);
    if (!pCheck.valid) {
      res.status(400).json({ error: pCheck.error });
      return;
    }

    if (rawCurrent === rawNew) {
      res.status(400).json({ error: 'Kata sandi baru harus berbeda dari kata sandi saat ini.' });
      return;
    }

    const db = getDb();
    const row = db
      .prepare('SELECT password_hash FROM users WHERE id = ?')
      .get(actor.id) as { password_hash: string } | undefined;

    if (!row || !verifyPassword(rawCurrent, row.password_hash)) {
      res.status(401).json({ error: 'Kata sandi saat ini tidak sesuai.' });
      return;
    }

    const nextHash = hashPassword(rawNew);
    const now = new Date().toISOString();

    withTransaction(db, () => {
      db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(nextHash, now, actor.id);

      if (req.authTokenHash) {
        db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(
          actor.id,
          req.authTokenHash,
        );
      }

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'PASSWORD_CHANGED_SELF',
        entityType: 'auth',
        entityId: actor.id,
        summary: `${actor.fullName} memperbarui kata sandi pribadinya`,
      });
    });

    res.json({ message: 'Kata sandi Anda berhasil diperbarui.' });
  } catch (error) {
    console.error('Self password change error:', error);
    res.status(500).json({ error: 'Gagal memperbarui kata sandi.' });
  }
});

authRouter.post('/logout', requireAuth, (req: AuthRequest, res) => {
  try {
    const db = getDb();
    if (req.authTokenHash) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.authTokenHash);
    }
    if (req.authUser) {
      recordAuditLog(db, {
        actorId: req.authUser.id,
        actorName: req.authUser.fullName,
        actorRole: req.authUser.roleCode,
        action: 'LOGOUT',
        entityType: 'auth',
        entityId: req.authUser.id,
        summary: `${req.authUser.fullName} keluar dari sistem`,
      });
    }
    clearSessionCookie(res);
    res.json({ success: true });
  } catch (error) {
    console.error('Logout error:', error);
    res.status(500).json({ error: 'Gagal keluar dari sesi.' });
  }
});

authRouter.get('/me', requireAuth, (req: AuthRequest, res) => {
  res.json({ user: req.authUser });
});
