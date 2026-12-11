// CAREi db.js - Local PostgreSQL version
// Replaces Neon serverless driver with node-postgres (pg)
import pg from 'pg'
import { verifyToken, tokenLookup } from './hash.js'

const { Pool } = pg
let _pool = null

function getPool() {
  if (!_pool) {
    const connectionString = process.env.DATABASE_URL
    if (!connectionString) throw new Error('DATABASE_URL not set')
    _pool = new Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    })
  }
  return _pool
}

// Tagged template function that mimics Neon's sql tagged template
function makeSql(connectionString) {
  const pool = getPool()
  function sql(strings, ...values) {
    let query = strings[0]
    const params = []
    for (let i = 0; i < values.length; i++) {
      params.push(values[i])
      query += String.fromCharCode(36) + (i + 1) + strings[i + 1]
    }
    return pool.query(query, params).then(res => res.rows)
  }
  sql.query = async (text, values) => {
    const res = await pool.query(text, values)
    return res.rows
  }
  return sql
}

export function getSql() {
  const connectionString = process.env.DATABASE_URL
  if (!connectionString) throw new Error('DATABASE_URL not set')
  return makeSql(connectionString)
}

export function getClient() {
  return getPool()
}

let initPromise = null

export async function ensureTables() {
  if (initPromise) return initPromise
  initPromise = runMigrations().catch((err) => {
    initPromise = null
    throw err
  })
  return initPromise
}

async function runMigrations() {
  const sql = getSql()
  await sql`CREATE TABLE IF NOT EXISTS _migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TIMESTAMPTZ DEFAULT NOW())`
  const appliedRows = await sql`SELECT id FROM _migrations`
  const applied = new Set(appliedRows.map((r) => r.id))

  async function run(id, name, fn) {
    if (applied.has(id)) return
    try {
      await fn()
      await sql`INSERT INTO _migrations (id, name) VALUES (${id}, ${name})`
    } catch (err) {
      console.error(`Migration ${id} (${name}) failed:`, err.message)
      throw err
    }
  }

  // Migrations 1-41 are already applied from the Neon export
  // Just mark them as applied if not already
  // The actual table creation is handled by the schema import
  for (let i = 1; i <= 41; i++) {
    if (!applied.has(i)) {
      await sql`INSERT INTO _migrations (id, name) VALUES (${i}, ${'imported_from_neon'})`
    }
  }

  await run(42, 'vision_parity_tables', async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        tenant_id TEXT,
        client_id TEXT,
        visit_id TEXT,
        template_type TEXT NOT NULL,
        title TEXT NOT NULL,
        content JSONB NOT NULL,
        status TEXT DEFAULT 'draft',
        generated_by TEXT,
        confirmed_by TEXT,
        confirmed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_documents_tenant ON documents(tenant_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_documents_client ON documents(client_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(status)`

    await sql`
      CREATE TABLE IF NOT EXISTS reports (
        id TEXT PRIMARY KEY,
        tenant_id TEXT,
        client_id TEXT,
        visit_id TEXT,
        report_type TEXT NOT NULL,
        title TEXT,
        content JSONB NOT NULL,
        generated_by TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_reports_tenant ON reports(tenant_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_reports_client ON reports(client_id)`

    await sql`
      CREATE TABLE IF NOT EXISTS client_settings (
        id TEXT PRIMARY KEY,
        tenant_id TEXT,
        client_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT,
        updated_by TEXT,
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(client_id, key)
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_client_settings_client ON client_settings(client_id)`

    await sql`
      CREATE TABLE IF NOT EXISTS security_events (
        id TEXT PRIMARY KEY,
        tenant_id TEXT,
        event_type TEXT NOT NULL,
        actor_id TEXT,
        actor_email TEXT,
        subject_email TEXT,
        device_id TEXT,
        metadata JSONB,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_security_events_tenant ON security_events(tenant_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_security_events_type ON security_events(event_type)`
    await sql`CREATE INDEX IF NOT EXISTS idx_security_events_created ON security_events(created_at)`

    await sql`
      CREATE TABLE IF NOT EXISTS assistant_sessions (
        id TEXT PRIMARY KEY,
        tenant_id TEXT,
        user_id TEXT NOT NULL,
        title TEXT,
        messages JSONB NOT NULL DEFAULT '[]',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_assistant_sessions_user ON assistant_sessions(user_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_assistant_sessions_tenant ON assistant_sessions(tenant_id)`

    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMPTZ`
  })

  await run(43, 'client_geocode_columns', async () => {
    await sql`ALTER TABLE clients ADD COLUMN IF NOT EXISTS lat DOUBLE PRECISION`
    await sql`ALTER TABLE clients ADD COLUMN IF NOT EXISTS lng DOUBLE PRECISION`
    await sql`ALTER TABLE clients ADD COLUMN IF NOT EXISTS formatted_address TEXT`
    await sql`ALTER TABLE clients ADD COLUMN IF NOT EXISTS geocoded_at TIMESTAMPTZ`
  })

  await run(44, 'create_invite_links', async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS invite_links (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        token TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL DEFAULT 'carer',
        label TEXT,
        created_by TEXT REFERENCES users(id),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        expires_at TIMESTAMPTZ,
        max_uses INTEGER,
        uses INTEGER DEFAULT 0,
        active BOOLEAN DEFAULT TRUE
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_invite_links_token ON invite_links(token)`
    await sql`CREATE INDEX IF NOT EXISTS idx_invite_links_tenant ON invite_links(tenant_id)`
  })

  await run(45, 'create_client_requests', async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS client_requests (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        carer_id TEXT NOT NULL REFERENCES users(id),
        carer_name TEXT,
        message TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        resolved_at TIMESTAMPTZ,
        resolved_by TEXT
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_client_requests_tenant ON client_requests(tenant_id, status)`
    await sql`CREATE INDEX IF NOT EXISTS idx_client_requests_carer ON client_requests(carer_id)`
  })

  await run(46, 'backfill_user_tenant_ids', async () => {
    await sql`
      UPDATE users u SET tenant_id = (
        SELECT tenant_id FROM tenant_users tu WHERE tu.user_id = u.id LIMIT 1
      )
      WHERE (u.tenant_id IS NULL OR u.tenant_id = '')
        AND EXISTS (SELECT 1 FROM tenant_users tu WHERE tu.user_id = u.id)
    `
  })

  await run(47, 'add_token_lookup_indexes', async () => {
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS token_lookup TEXT`
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS refresh_token_lookup TEXT`
    await sql`CREATE INDEX IF NOT EXISTS idx_users_token_lookup ON users (token_lookup)`
    await sql`CREATE INDEX IF NOT EXISTS idx_users_refresh_lookup ON users (refresh_token_lookup)`
  })

  await run(48, 'create_push_tokens', async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS push_tokens (
        id SERIAL PRIMARY KEY,
        user_id TEXT NOT NULL,
        token TEXT NOT NULL,
        platform TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (user_id, token)
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_push_tokens_user ON push_tokens (user_id)`
  })

  // Per-account brute-force lockout (survives restarts, unlike the IP rate limiter)
  await run(50, 'create_login_attempts', async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS login_attempts (
        email TEXT NOT NULL,
        purpose TEXT NOT NULL DEFAULT 'login',
        failures INT NOT NULL DEFAULT 0,
        locked_until TIMESTAMPTZ,
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        PRIMARY KEY (email, purpose)
      )
    `
  })

  // Carer attribution on visits (visit-start never recorded who did the visit)
  await run(51, 'add_visit_carer_columns', async () => {
    await sql`ALTER TABLE IF EXISTS visits ADD COLUMN IF NOT EXISTS carer_id TEXT`
    await sql`ALTER TABLE IF EXISTS visits ADD COLUMN IF NOT EXISTS carer_name TEXT`
  })

  // client_settings predates the TEXT-id schema: prod has id INTEGER with a
  // sequence default and no updated_by — family-consent INSERTs fail on both.
  await run(52, 'fix_client_settings_schema', async () => {
    await sql`ALTER TABLE IF EXISTS client_settings ADD COLUMN IF NOT EXISTS updated_by TEXT`
    await sql`ALTER TABLE IF EXISTS client_settings ALTER COLUMN id DROP DEFAULT`
    await sql`ALTER TABLE IF EXISTS client_settings ALTER COLUMN id TYPE TEXT USING id::text`
  })

  // audit_logs predates the tenant schema: prod has a visit-centric shape
  // (visit_id/carer_id/entity_type) missing every column logAuditEvent and
  // the audit-logs endpoint need — all audit writes have been failing.
  await run(53, 'repair_audit_logs_schema', async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS audit_logs (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        tenant_id TEXT,
        action TEXT NOT NULL,
        resource TEXT,
        ip_address TEXT,
        user_agent TEXT,
        status_code INTEGER,
        details JSONB,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS user_id TEXT`
    await sql`ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS tenant_id TEXT`
    await sql`ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS resource TEXT`
    await sql`ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS ip_address TEXT`
    await sql`ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS user_agent TEXT`
    await sql`ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS status_code INTEGER`
    await sql`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'audit_logs' AND column_name = 'entity_type' AND is_nullable = 'NO') THEN
          ALTER TABLE audit_logs ALTER COLUMN entity_type DROP NOT NULL;
        END IF;
      END $$
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant ON audit_logs(tenant_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at)`
  })

  // invites table was never ported here from api/db.ts migration 6 — the
  // /api/invites and /api/bulk-invites endpoints have never worked in prod
  await run(54, 'create_invites', async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS invites (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        code TEXT NOT NULL UNIQUE,
        email TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'carer',
        created_by TEXT REFERENCES users(id),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL,
        used BOOLEAN DEFAULT FALSE,
        used_by TEXT REFERENCES users(id),
        used_at TIMESTAMPTZ
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_invites_code ON invites(code)`
    await sql`CREATE INDEX IF NOT EXISTS idx_invites_tenant ON invites(tenant_id)`
  })

  // body-map.ts INSERTs photo_url but the column was never created — photo
  // attachments on body-map marks 500 in prod. The table itself was also
  // never declared here, so create it for fresh installs too.
  await run(55, 'body_map_marks_schema', async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS body_map_marks (
        id TEXT PRIMARY KEY,
        visit_id TEXT NOT NULL,
        client_id TEXT,
        carer_id TEXT,
        x INTEGER NOT NULL,
        y INTEGER NOT NULL,
        side TEXT DEFAULT 'anterior',
        type TEXT DEFAULT 'skin_integrity',
        note TEXT,
        photo_url TEXT,
        tenant_id TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`ALTER TABLE body_map_marks ADD COLUMN IF NOT EXISTS photo_url TEXT`
    await sql`ALTER TABLE body_map_marks ADD COLUMN IF NOT EXISTS tenant_id TEXT`
  })
}

// ─── Helper functions ───

export function setCors(req, res) {
  const origin = req.headers?.origin || '*'
  res.setHeader('Access-Control-Allow-Origin', origin)
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Tenant-Slug')
  res.setHeader('Access-Control-Allow-Credentials', 'true')
}

export function getAuthToken(req) {
  const authHeader = req.headers?.authorization || req.headers?.Authorization
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7)
  }
  // Check cookies
  if (req.headers?.cookie) {
    const cookies = req.headers.cookie.split(';').reduce((acc, c) => {
      const [k, v] = c.trim().split('=')
      acc[k] = v
      return acc
    }, {})
    if (cookies.carei_token) return cookies.carei_token
  }
  return null
}

export function getTenantSlug(req) {
  // From header
  if (req.headers?.['x-tenant-slug']) return req.headers['x-tenant-slug']
  if (req.query?.tenantSlug) return req.query.tenantSlug
  // From URL path /tenant/:slug/...
  const url = req.url || ''
  const match = url.match(/\/tenant\/([^\/]+)/)
  if (match) return match[1]
  return null
}

export async function getTenantFromSlug(slug) {
  const sql = getSql()
  const rows = await sql`SELECT * FROM tenants WHERE slug = ${slug} LIMIT 1`
  return rows[0] || null
}

export async function getUserFromToken(sql, token) {
  // Indexed lookup first — O(1) instead of scrypt-verifying every user
  const lookupRows = await sql`SELECT id, name, email, phone, region, role, token_hash, token_expires_at FROM users WHERE token_lookup = ${tokenLookup(token)} LIMIT 1`
  if (lookupRows[0]) {
    const u = lookupRows[0]
    const valid = await verifyToken(token, u.token_hash)
    if (valid && (!u.token_expires_at || new Date(u.token_expires_at) >= new Date())) {
      return { id: u.id, name: u.name, role: u.role, email: u.email }
    }
  }
  // Bounded fallback for sessions issued before token_lookup existed
  const hashedUsers = await sql`SELECT id, name, email, phone, region, role, token_hash, token_expires_at FROM users WHERE token_lookup IS NULL AND token_hash IS NOT NULL`
  for (const u of hashedUsers) {
    const valid = await verifyToken(token, u.token_hash)
    if (valid) {
      if (u.token_expires_at && new Date(u.token_expires_at) < new Date()) continue
      return { id: u.id, name: u.name, role: u.role, email: u.email }
    }
  }
  // Fallback: plaintext token during transition
  const rows = await sql`SELECT id, name, role, email FROM users WHERE token = ${token} LIMIT 1`
  return rows[0] ? { id: rows[0].id, name: rows[0].name, role: rows[0].role, email: rows[0].email } : null
}

export async function addUserToTenant(userId, tenantId, role = 'carer') {
  const sql = getSql()
  const id = `tu-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  await sql`INSERT INTO tenant_users (id, tenant_id, user_id, role) VALUES (${id}, ${tenantId}, ${userId}, ${role}) ON CONFLICT (tenant_id, user_id) DO UPDATE SET role = ${role}`
  await sql`UPDATE users SET tenant_id = ${tenantId} WHERE id = ${userId} AND (tenant_id IS NULL OR tenant_id = '')`
}

export async function verifyTenantAccess(userId, tenantId) {
  const sql = getSql()
  const rows = await sql`SELECT role FROM tenant_users WHERE user_id = ${userId} AND tenant_id = ${tenantId} LIMIT 1`
  if (rows.length === 0) return { hasAccess: false, role: null }
  return { hasAccess: true, role: rows[0].role }
}

export async function logAuditEvent(data) {
  try {
    const sql = getSql()
    const id = `audit-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    await sql`INSERT INTO audit_logs (id, user_id, tenant_id, action, resource, ip_address, user_agent, status_code, details) VALUES (${id}, ${data.userId || null}, ${data.tenantId || null}, ${data.action}, ${data.resource || null}, ${data.ipAddress || null}, ${data.userAgent || null}, ${data.statusCode || null}, ${data.details ? JSON.stringify(data.details) : null})`
  } catch (err) {
    console.error('Audit log error:', err.message)
  }
}

export async function logSecurityEvent(data) {
  try {
    const sql = getSql()
    const id = `sec-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    await sql`INSERT INTO security_events (id, tenant_id, event_type, actor_id, actor_email, subject_email, device_id, metadata) VALUES (${id}, ${data.tenantId || null}, ${data.eventType}, ${data.actorId || null}, ${data.actorEmail?.toLowerCase().trim() || null}, ${data.subjectEmail?.toLowerCase().trim() || null}, ${data.deviceId || null}, ${data.metadata ? JSON.stringify(data.metadata) : null})`
  } catch (err) {
    console.error('Security event log error:', err.message)
  }
}

export async function getUserTenants(userId) {
  const sql = getSql()
  try {
    const rows = await sql`SELECT t.id as tenant_id, t.slug, t.name, tu.role FROM tenant_users tu JOIN tenants t ON t.id = tu.tenant_id WHERE tu.user_id = ${userId} ORDER BY tu.joined_at DESC`
    return rows.map(r => ({ tenantId: r.tenant_id, slug: r.slug, name: r.name, role: r.role }))
  } catch (err) {
    if (err.message?.includes('does not exist')) return []
    throw err
  }
}

export async function createTenant(data) {
  const sql = getSql()
  const id = `tenant-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  await sql`INSERT INTO tenants (id, slug, name, domain, plan) VALUES (${id}, ${data.slug}, ${data.name}, ${data.domain || null}, ${data.plan || 'trial'})`
  return { id }
}

export async function getTenantMemberCount(tenantId) {
  const sql = getSql()
  const rows = await sql`SELECT COUNT(*) as count FROM tenant_users WHERE tenant_id = ${tenantId}`
  return parseInt(rows[0]?.count || '0', 10)
}

export async function getTenantClientCount(tenantId) {
  const sql = getSql()
  const rows = await sql`SELECT COUNT(*) as count FROM clients WHERE tenant_id = ${tenantId}`
  return parseInt(rows[0]?.count || '0', 10)
}

export async function getTenantVisitCount(tenantId) {
  const sql = getSql()
  const rows = await sql`SELECT COUNT(*) as count FROM visits WHERE tenant_id = ${tenantId}`
  return parseInt(rows[0]?.count || '0', 10)
}

export async function getTenantMembers(tenantId) {
  const sql = getSql()
  const rows = await sql`SELECT u.id, u.name, u.email, tu.role, tu.joined_at FROM tenant_users tu JOIN users u ON u.id = tu.user_id WHERE tu.tenant_id = ${tenantId} ORDER BY tu.joined_at DESC`
  return rows.map(r => ({ id: r.id, name: r.name, email: r.email, role: r.role, joined_at: r.joined_at }))
}

export async function getTenantStats(tenantId) {
  const sql = getSql()
  const today = new Date().toISOString().split('T')[0]
  let user_count = 0, client_count = 0, visit_count = 0, active_today = 0
  try { const u = await sql`SELECT COUNT(*) as count FROM tenant_users WHERE tenant_id = ${tenantId}`; user_count = parseInt(u[0]?.count || '0', 10) } catch {}
  try { const c = await sql`SELECT COUNT(*) as count FROM clients WHERE tenant_id = ${tenantId}`; client_count = parseInt(c[0]?.count || '0', 10) } catch {}
  try { const v = await sql`SELECT COUNT(*) as count FROM visits WHERE tenant_id = ${tenantId}`; visit_count = parseInt(v[0]?.count || '0', 10) } catch {}
  try { const a = await sql`SELECT COUNT(*) as count FROM visits WHERE tenant_id = ${tenantId} AND DATE(clock_in_at) = ${today}`; active_today = parseInt(a[0]?.count || '0', 10) } catch {}
  return { user_count, client_count, visit_count, active_today }
}

export async function getAllTenantsWithStats() {
  const sql = getSql()
  let tenantRows
  try {
    tenantRows = await sql`SELECT t.*, (SELECT COUNT(*) FROM tenant_users WHERE tenant_id = t.id) as user_count, (SELECT COUNT(*) FROM clients WHERE tenant_id = t.id) as client_count, (SELECT COUNT(*) FROM visits WHERE tenant_id = t.id) as visit_count FROM tenants t ORDER BY t.created_at DESC`
  } catch {
    tenantRows = await sql`SELECT * FROM tenants ORDER BY created_at DESC`
  }
  const needsCounts = tenantRows.length > 0 && tenantRows[0].user_count === undefined
  if (needsCounts) {
    for (const t of tenantRows) {
      try { const u = await sql`SELECT COUNT(*) as count FROM tenant_users WHERE tenant_id = ${t.id}`; t.user_count = parseInt(u[0]?.count || '0', 10) } catch { t.user_count = 0 }
      try { const c = await sql`SELECT COUNT(*) as count FROM clients WHERE tenant_id = ${t.id}`; t.client_count = parseInt(c[0]?.count || '0', 10) } catch { t.client_count = 0 }
      try { const v = await sql`SELECT COUNT(*) as count FROM visits WHERE tenant_id = ${t.id}`; t.visit_count = parseInt(v[0]?.count || '0', 10) } catch { t.visit_count = 0 }
    }
  }
  return tenantRows.map(r => ({
    id: r.id, slug: r.slug, name: r.name, plan: r.plan,
    active: r.active ?? true, max_users: r.max_users ?? 3, max_clients: r.max_clients ?? 10,
    subscription_status: r.subscription_status ?? 'active',
    price_per_carer: r.price_per_carer ? parseFloat(r.price_per_carer) : null,
    billing_model: r.billing_model ?? 'per-carer',
    user_count: parseInt(r.user_count || '0', 10),
    client_count: parseInt(r.client_count || '0', 10),
    visit_count: parseInt(r.visit_count || '0', 10),
    created_at: r.created_at,
  }))
}

export function checkRateLimit(req, key, maxRequests, windowMs = 60000) {
  const clientIp = req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown'
  const storeKey = clientIp + ':' + key
  const now = Date.now()
  if (!rateLimitStore.has(storeKey) || now > rateLimitStore.get(storeKey).resetAt) {
    rateLimitStore.set(storeKey, { count: 1, resetAt: now + windowMs })
    return { allowed: true }
  }
  const entry = rateLimitStore.get(storeKey)
  if (entry.count >= maxRequests) {
    return { allowed: false, retryAfter: Math.ceil((entry.resetAt - now) / 1000) }
  }
  entry.count++
  return { allowed: true }
}

const rateLimitStore = new Map()

// Per-account lockout — complements the IP rate limiter, which an attacker
// can bypass by rotating IPs. 5 consecutive failures locks the account 15 min.
const LOCKOUT_MAX_FAILURES = 5
const LOCKOUT_MINUTES = 15

export async function checkAccountLock(email, purpose = 'login') {
  const sql = getSql()
  const rows = await sql`
    SELECT locked_until FROM login_attempts
    WHERE email = ${email.toLowerCase()} AND purpose = ${purpose}
  `
  const lockedUntil = rows[0]?.locked_until ? new Date(rows[0].locked_until).getTime() : 0
  if (lockedUntil > Date.now()) {
    return { locked: true, retryAfter: Math.ceil((lockedUntil - Date.now()) / 1000) }
  }
  return { locked: false }
}

export async function recordLoginFailure(email, purpose = 'login') {
  const sql = getSql()
  const normalized = email.toLowerCase()
  const rows = await sql`
    SELECT failures, locked_until FROM login_attempts
    WHERE email = ${normalized} AND purpose = ${purpose}
  `
  const cur = rows[0]
  const stillLocked = cur?.locked_until && new Date(cur.locked_until).getTime() > Date.now()
  const failures = stillLocked ? cur.failures : (cur?.failures ?? 0) + 1

  if (!stillLocked && failures >= LOCKOUT_MAX_FAILURES) {
    const lockedUntil = new Date(Date.now() + LOCKOUT_MINUTES * 60_000).toISOString()
    await sql`
      INSERT INTO login_attempts (email, purpose, failures, locked_until, updated_at)
      VALUES (${normalized}, ${purpose}, 0, ${lockedUntil}, NOW())
      ON CONFLICT (email, purpose) DO UPDATE
      SET failures = 0, locked_until = ${lockedUntil}, updated_at = NOW()
    `
    return { locked: true, retryAfter: LOCKOUT_MINUTES * 60 }
  }

  await sql`
    INSERT INTO login_attempts (email, purpose, failures, locked_until, updated_at)
    VALUES (${normalized}, ${purpose}, ${failures}, NULL, NOW())
    ON CONFLICT (email, purpose) DO UPDATE
    SET failures = ${failures}, updated_at = NOW()
  `
  return { locked: false }
}

export async function clearLoginFailures(email, purpose = 'login') {
  const sql = getSql()
  await sql`
    DELETE FROM login_attempts WHERE email = ${email.toLowerCase()} AND purpose = ${purpose}
  `
}

export async function withTenant(req, res, handler) {
  const sql = getSql()
  const tenantSlug = getTenantSlug(req)
  if (!tenantSlug) {
    res.status(400).json({ error: 'Tenant slug required.' })
    return
  }
  const tenant = await getTenantFromSlug(tenantSlug)
  if (!tenant) {
    res.status(404).json({ error: 'Tenant not found' })
    return
  }
  const token = getAuthToken(req)
  if (!token) {
    res.status(401).json({ error: 'Authentication required' })
    return
  }
  const user = await getUserFromToken(sql, token)
  if (!user) {
    res.status(401).json({ error: 'Invalid token' })
    return
  }
  const access = await verifyTenantAccess(user.id, tenant.id)
  if (!access.hasAccess) {
    res.status(403).json({ error: 'Access denied for this organization' })
    return
  }
  await handler({ tenantId: tenant.id, userId: user.id, role: access.role, sql })
}
