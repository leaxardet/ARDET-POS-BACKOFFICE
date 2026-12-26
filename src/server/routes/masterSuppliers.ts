import { Router } from 'express';
import { getDb, withTransaction } from '../../db/database.ts';
import { normalizeSku, validatePhoneNumber, validateTextMaxLength } from '../../lib/masterData.ts';
import { validateEmail } from '../../lib/security.ts';
import { recordAuditLog } from '../audit.ts';
import {
  requireAnyPermission,
  requireAuth,
  requirePermission,
  type AuthRequest,
} from '../authMiddleware.ts';

export const masterSuppliersRouter = Router();
masterSuppliersRouter.use(requireAuth);

masterSuppliersRouter.get(
  '/',
  requireAnyPermission(['purchasing.view', 'purchasing.manage']),
  (_req, res) => {
    try {
      const db = getDb();
      const rows = db
        .prepare(
          `SELECT id, code, name, contact_person, phone, email, address, payment_terms, notes, is_active, created_at, updated_at
           FROM suppliers
           ORDER BY is_active DESC, name ASC`,
        )
        .all() as Array<{
        id: number;
        code: string;
        name: string;
        contact_person: string;
        phone: string;
        email: string;
        address: string;
        payment_terms: string;
        notes: string;
        is_active: number;
        created_at: string;
        updated_at: string;
      }>;

      res.json({
        suppliers: rows.map((r) => ({
          id: r.id,
          code: r.code,
          name: r.name,
          contactPerson: r.contact_person,
          phone: r.phone,
          email: r.email,
          address: r.address,
          paymentTerms: r.payment_terms,
          notes: r.notes,
          isActive: r.is_active === 1,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        })),
      });
    } catch (error) {
      console.error('List suppliers failed:', error);
      res.status(500).json({ error: 'Gagal memuat daftar supplier.' });
    }
  },
);

masterSuppliersRouter.post('/', requirePermission('purchasing.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const { code, name, contactPerson, phone, email, address, paymentTerms, notes } = req.body ?? {};
    const cleanCode = typeof code === 'string' ? normalizeSku(code) : '';
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const contactCheck = validateTextMaxLength(contactPerson, 'Nama kontak / PIC', 80);
    const phoneCheck = validatePhoneNumber(typeof phone === 'string' ? phone : '');
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const addrCheck = validateTextMaxLength(address, 'Alamat supplier', 300);
    const termsCheck = validateTextMaxLength(
      typeof paymentTerms === 'string' && paymentTerms.trim() ? paymentTerms : 'Cash',
      'Termin pembayaran',
      40,
    );
    const notesCheck = validateTextMaxLength(notes, 'Catatan supplier', 300);

    if (cleanCode.length < 2) {
      res.status(400).json({ error: 'Kode supplier minimal 2 karakter alfanumerik.' });
      return;
    }
    if (cleanName.length < 2 || cleanName.length > 90) {
      res.status(400).json({ error: 'Nama supplier harus 2–90 karakter.' });
      return;
    }
    if (!contactCheck.ok) {
      res.status(400).json({ error: contactCheck.error });
      return;
    }
    if (!phoneCheck.ok) {
      res.status(400).json({ error: phoneCheck.error });
      return;
    }
    if (cleanEmail) {
      if (cleanEmail.length > 120) {
        res.status(400).json({ error: 'Email supplier maksimal 120 karakter.' });
        return;
      }
      const eCheck = validateEmail(cleanEmail);
      if (!eCheck.valid) {
        res.status(400).json({ error: eCheck.error });
        return;
      }
    }
    if (!addrCheck.ok) {
      res.status(400).json({ error: addrCheck.error });
      return;
    }
    if (!termsCheck.ok) {
      res.status(400).json({ error: termsCheck.error });
      return;
    }
    if (!notesCheck.ok) {
      res.status(400).json({ error: notesCheck.error });
      return;
    }

    const db = getDb();
    const dup = db.prepare('SELECT id FROM suppliers WHERE code = ?').get(cleanCode);
    if (dup) {
      res.status(409).json({ error: `Kode supplier "${cleanCode}" sudah terdaftar.` });
      return;
    }

    const now = new Date().toISOString();
    const newId = withTransaction(db, () => {
      const info = db
        .prepare(
          `INSERT INTO suppliers (code, name, contact_person, phone, email, address, payment_terms, notes, is_active, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        )
        .run(
          cleanCode,
          cleanName,
          contactCheck.value,
          phoneCheck.value,
          cleanEmail,
          addrCheck.value,
          termsCheck.value,
          notesCheck.value,
          actor.id,
          now,
          now,
        );

      const id = Number(info.lastInsertRowid);
      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'SUPPLIER_CREATED',
        entityType: 'supplier',
        entityId: id,
        summary: `Menambahkan supplier "${cleanName}" [${cleanCode}] (${termsCheck.value})`,
        after: {
          code: cleanCode,
          name: cleanName,
          contactPerson: contactCheck.value,
          phone: phoneCheck.value,
          email: cleanEmail,
          paymentTerms: termsCheck.value,
        },
      });
      return id;
    });

    res.status(201).json({ id: newId, message: 'Supplier berhasil ditambahkan.' });
  } catch (error) {
    console.error('Create supplier failed:', error);
    res.status(500).json({ error: 'Gagal menambahkan supplier.' });
  }
});

masterSuppliersRouter.patch('/:id', requirePermission('purchasing.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const supplierId = Number(req.params['id']);
    if (!Number.isInteger(supplierId) || supplierId <= 0) {
      res.status(400).json({ error: 'ID supplier tidak valid.' });
      return;
    }

    const db = getDb();
    const existing = db
      .prepare(
        `SELECT id, code, name, contact_person, phone, email, address, payment_terms, notes, is_active
         FROM suppliers WHERE id = ?`,
      )
      .get(supplierId) as
      | {
          id: number;
          code: string;
          name: string;
          contact_person: string;
          phone: string;
          email: string;
          address: string;
          payment_terms: string;
          notes: string;
          is_active: number;
        }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Supplier tidak ditemukan.' });
      return;
    }

    const { code, name, contactPerson, phone, email, address, paymentTerms, notes, isActive } = req.body ?? {};
    const nextCode = typeof code === 'string' && code.trim() ? normalizeSku(code) : existing.code;
    const nextName = typeof name === 'string' && name.trim() ? name.trim() : existing.name;
    const contactCheck =
      contactPerson !== undefined
        ? validateTextMaxLength(contactPerson, 'Nama kontak / PIC', 80)
        : { ok: true as const, value: existing.contact_person };
    const phoneCheck =
      phone !== undefined
        ? validatePhoneNumber(typeof phone === 'string' ? phone : '')
        : { ok: true as const, value: existing.phone };
    const nextEmail = typeof email === 'string' ? email.trim().toLowerCase() : existing.email;
    const addrCheck =
      address !== undefined
        ? validateTextMaxLength(address, 'Alamat supplier', 300)
        : { ok: true as const, value: existing.address };
    const termsCheck =
      typeof paymentTerms === 'string' && paymentTerms.trim()
        ? validateTextMaxLength(paymentTerms, 'Termin pembayaran', 40)
        : { ok: true as const, value: existing.payment_terms };
    const notesCheck =
      notes !== undefined
        ? validateTextMaxLength(notes, 'Catatan supplier', 300)
        : { ok: true as const, value: existing.notes };
    const nextActive = typeof isActive === 'boolean' ? (isActive ? 1 : 0) : existing.is_active;

    if (nextCode.length < 2 || nextName.length < 2 || nextName.length > 90) {
      res.status(400).json({ error: 'Kode atau nama supplier tidak valid.' });
      return;
    }
    if (!contactCheck.ok) {
      res.status(400).json({ error: contactCheck.error });
      return;
    }
    if (!phoneCheck.ok) {
      res.status(400).json({ error: phoneCheck.error });
      return;
    }
    if (nextEmail) {
      if (nextEmail.length > 120) {
        res.status(400).json({ error: 'Email supplier maksimal 120 karakter.' });
        return;
      }
      const eCheck = validateEmail(nextEmail);
      if (!eCheck.valid) {
        res.status(400).json({ error: eCheck.error });
        return;
      }
    }
    if (!addrCheck.ok) {
      res.status(400).json({ error: addrCheck.error });
      return;
    }
    if (!termsCheck.ok) {
      res.status(400).json({ error: termsCheck.error });
      return;
    }
    if (!notesCheck.ok) {
      res.status(400).json({ error: notesCheck.error });
      return;
    }

    const dup = db.prepare('SELECT id FROM suppliers WHERE code = ? AND id != ?').get(nextCode, supplierId);
    if (dup) {
      res.status(409).json({ error: `Kode supplier "${nextCode}" sudah digunakan.` });
      return;
    }

    const now = new Date().toISOString();
    withTransaction(db, () => {
      db.prepare(
        `UPDATE suppliers
         SET code = ?, name = ?, contact_person = ?, phone = ?, email = ?, address = ?, payment_terms = ?, notes = ?, is_active = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        nextCode,
        nextName,
        contactCheck.value,
        phoneCheck.value,
        nextEmail,
        addrCheck.value,
        termsCheck.value,
        notesCheck.value,
        nextActive,
        now,
        supplierId,
      );

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'SUPPLIER_UPDATED',
        entityType: 'supplier',
        entityId: supplierId,
        summary: `Memperbarui supplier "${nextName}" [${nextCode}] (${nextActive === 1 ? 'Aktif' : 'Nonaktif'})`,
        before: {
          code: existing.code,
          name: existing.name,
          contactPerson: existing.contact_person,
          phone: existing.phone,
          email: existing.email,
          address: existing.address,
          paymentTerms: existing.payment_terms,
          notes: existing.notes,
          isActive: existing.is_active === 1,
        },
        after: {
          code: nextCode,
          name: nextName,
          contactPerson: contactCheck.value,
          phone: phoneCheck.value,
          email: nextEmail,
          address: addrCheck.value,
          paymentTerms: termsCheck.value,
          notes: notesCheck.value,
          isActive: nextActive === 1,
        },
      });
    });

    res.json({ message: 'Data supplier berhasil diperbarui.' });
  } catch (error) {
    console.error('Update supplier failed:', error);
    res.status(500).json({ error: 'Gagal memperbarui supplier.' });
  }
});
