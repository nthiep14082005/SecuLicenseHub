const { query } = require('../../db/pool');
const { check, integer } = require('../../utils/http.util');
const { writeAuditLog } = require('../../utils/audit.util');

exports.create = async body => {
  const values = Object.entries({ fullName: 120, email: 150, subject: 200, message: 4000 }).map(([key, max]) => {
    const value = body?.[key];
    check(typeof value === 'string' && value.trim() && value.length <= max, 'Thông tin liên hệ thiếu hoặc quá dài.');
    return value.trim();
  });
  check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values[1]), 'Email không hợp lệ.');
  const { rows } = await query(`INSERT INTO contacts(full_name,email,subject,message)
    VALUES ($1,$2,$3,$4) RETURNING contact_id AS "contactId", status`, values);
  return rows[0];
};

exports.list = async ({ page = 1, limit = 20 }) => {
  page = integer(page);
  limit = integer(limit, 100);
  const { rows } = await query(`SELECT contact_id AS "contactId",full_name AS "fullName",email,subject,
    message,status,created_at AS "createdAt" FROM contacts ORDER BY contact_id DESC LIMIT $1 OFFSET $2`,
  [limit, (page - 1) * limit]);
  const totalItems = (await query('SELECT COUNT(*)::int AS total FROM contacts')).rows[0].total;
  return { data: rows, pagination: { page, limit, totalItems, totalPages: Math.ceil(totalItems / limit) } };
};

exports.resolve = async req => {
  const id = integer(req.params.id);
  const { rows } = await query(`UPDATE contacts SET status='RESOLVED' WHERE contact_id=$1
    RETURNING contact_id AS "contactId", status`, [id]);
  check(rows.length, 'Không tìm thấy liên hệ.', 404);
  await writeAuditLog({ userId: req.user.userId, req, action: 'CONTACT_RESOLVED', resource: 'contacts:' + id });
  return rows[0];
};
