import { neon, Client } from '@neondatabase/serverless'
import { verifyToken, tokenLookup } from './hash.js'

export function getSql() {
  const connectionString = process.env.DATABASE_URL
  if (!connectionString) throw new Error('DATABASE_URL not set')
  return neon(connectionString)
}

export function getClient() {
  const connectionString = process.env.DATABASE_URL
  if (!connectionString) throw new Error('DATABASE_URL not set')
  return new Client(connectionString)
}

let initPromise: Promise<void> | null = null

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

  // Migration tracking table (always first)
  await sql`
    CREATE TABLE IF NOT EXISTS _migrations (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TIMESTAMPTZ DEFAULT NOW()
    )
  `

  const appliedRows = await sql`SELECT id FROM _migrations` as { id: number }[]
  const applied = new Set(appliedRows.map((r) => r.id))

  async function run(id: number, name: string, fn: () => Promise<void>) {
    if (applied.has(id)) return
    try {
      await fn()
      await sql`INSERT INTO _migrations (id, name) VALUES (${id}, ${name})`
    } catch (err: any) {
      console.error(`Migration ${id} (${name}) failed:`, err.message)
      throw err
    }
  }

  await run(1, 'core_tables', async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS visits (
        id TEXT PRIMARY KEY,
        client_name TEXT NOT NULL,
        client_age INTEGER,
        client_address TEXT,
        visit_time TEXT,
        visit_duration TEXT,
        elapsed INTEGER,
        tasks JSONB,
        fluid INTEGER,
        notes TEXT,
        medications JSONB,
        handover_note TEXT,
        clock_out_at TIMESTAMPTZ,
        bp_systolic INTEGER,
        bp_diastolic INTEGER,
        pulse INTEGER,
        o2_sat INTEGER,
        fluid_glasses INTEGER,
        meal_status TEXT,
        mood TEXT,
        wellbeing_note TEXT,
        clock_in_at TIMESTAMPTZ,
        status TEXT DEFAULT 'pending',
        submitted_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`
      CREATE TABLE IF NOT EXISTS sos_alerts (
        id TEXT PRIMARY KEY,
        visit_id TEXT,
        location TEXT,
        timestamp TIMESTAMPTZ DEFAULT NOW(),
        resolved BOOLEAN DEFAULT FALSE
      )
    `
    await sql`
      CREATE TABLE IF NOT EXISTS scheduled_visits (
        id TEXT PRIMARY KEY,
        client_id TEXT,
        client_name TEXT NOT NULL,
        carer_id TEXT,
        carer_name TEXT,
        time TEXT,
        duration TEXT,
        status TEXT DEFAULT 'pending',
        tasks JSONB,
        flags JSONB,
        recurring TEXT DEFAULT 'none',
        visit_date DATE DEFAULT CURRENT_DATE
      )
    `
    await sql`
      CREATE TABLE IF NOT EXISTS clients (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        age INTEGER,
        address TEXT,
        conditions JSONB,
        medications JSONB,
        preferences TEXT,
        emergency_contact TEXT,
        allergies TEXT,
        dysphagia_protocol TEXT,
        support_framework TEXT,
        communication_guidance TEXT,
        mobility TEXT,
        care_cues JSONB,
        bp_baseline_systolic INTEGER,
        bp_baseline_diastolic INTEGER
      )
    `
    await sql`ALTER TABLE clients ADD COLUMN IF NOT EXISTS bp_baseline_systolic INTEGER`
    await sql`ALTER TABLE clients ADD COLUMN IF NOT EXISTS bp_baseline_diastolic INTEGER`
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS bp_systolic INTEGER`
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS bp_diastolic INTEGER`
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS pulse INTEGER`
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS o2_sat INTEGER`
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS fluid_glasses INTEGER`
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS meal_status TEXT`
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS mood TEXT`
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS wellbeing_note TEXT`
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS client_id TEXT`
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS clock_in_at TIMESTAMPTZ`
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'pending'`
    await sql`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        phone TEXT NOT NULL,
        region TEXT NOT NULL,
        pin TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'carer',
        token TEXT,
        biometrics_enabled BOOLEAN DEFAULT FALSE,
        webauthn_credential JSONB,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'active'`
    await sql`
      CREATE TABLE IF NOT EXISTS visit_drafts (
        visit_id TEXT PRIMARY KEY,
        data JSONB NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`
      CREATE TABLE IF NOT EXISTS incidents (
        id TEXT PRIMARY KEY,
        visit_id TEXT,
        carer_id TEXT,
        carer_name TEXT,
        client_id TEXT,
        client_name TEXT,
        type TEXT NOT NULL,
        description TEXT,
        severity TEXT DEFAULT 'medium',
        timestamp TIMESTAMPTZ DEFAULT NOW(),
        resolved BOOLEAN DEFAULT FALSE
      )
    `
    await sql`ALTER TABLE incidents ADD COLUMN IF NOT EXISTS visit_id TEXT`
    await sql`
      CREATE TABLE IF NOT EXISTS voice_memos (
        id TEXT PRIMARY KEY,
        visit_id TEXT,
        carer_id TEXT,
        client_id TEXT,
        audio_url TEXT,
        duration INTEGER,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`
      CREATE TABLE IF NOT EXISTS caregiver_client_assignments (
        id TEXT PRIMARY KEY,
        caregiver_id TEXT NOT NULL,
        client_id TEXT NOT NULL,
        visit_date DATE,
        visit_time TEXT,
        instructions TEXT,
        assigned_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(caregiver_id, client_id)
      )
    `
    await sql`ALTER TABLE caregiver_client_assignments ADD COLUMN IF NOT EXISTS visit_date DATE`
    await sql`ALTER TABLE caregiver_client_assignments ADD COLUMN IF NOT EXISTS visit_time TEXT`
    await sql`ALTER TABLE caregiver_client_assignments ADD COLUMN IF NOT EXISTS instructions TEXT`
    await sql`
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT,
        frequency TEXT DEFAULT 'daily',
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`
      CREATE TABLE IF NOT EXISTS task_logs (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        caregiver_id TEXT NOT NULL,
        task_name TEXT NOT NULL,
        start_time TIMESTAMPTZ,
        complete_time TIMESTAMPTZ,
        notes TEXT,
        duration_minutes INTEGER,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`
      CREATE TABLE IF NOT EXISTS medication_logs (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        caregiver_id TEXT,
        visit_id TEXT,
        medication_name TEXT NOT NULL,
        dose TEXT,
        administered_at TIMESTAMPTZ DEFAULT NOW(),
        status TEXT DEFAULT 'given',
        witness_name TEXT,
        reason TEXT,
        notes TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`ALTER TABLE medication_logs ADD COLUMN IF NOT EXISTS caregiver_id TEXT`
    await sql`ALTER TABLE medication_logs ADD COLUMN IF NOT EXISTS visit_id TEXT`
    await sql`ALTER TABLE medication_logs ADD COLUMN IF NOT EXISTS administered_at TIMESTAMPTZ DEFAULT NOW()`
    await sql`ALTER TABLE medication_logs ADD COLUMN IF NOT EXISTS witness_name TEXT`
    await sql`ALTER TABLE medication_logs ADD COLUMN IF NOT EXISTS notes TEXT`
    await sql`ALTER TABLE medication_logs ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW()`
    try { await sql`ALTER TABLE medication_logs RENAME COLUMN carer_id TO caregiver_id` } catch {}
    try { await sql`ALTER TABLE medication_logs RENAME COLUMN timestamp TO administered_at` } catch {}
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
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`ALTER TABLE body_map_marks ADD COLUMN IF NOT EXISTS photo_url TEXT`
    await sql`ALTER TABLE clients ADD COLUMN IF NOT EXISTS pbs_framework JSONB`
    await sql`
      CREATE TABLE IF NOT EXISTS agencies (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        phone TEXT,
        logo TEXT,
        settings JSONB,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS approval_status TEXT DEFAULT 'pending'`
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ`
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS approved_by TEXT`
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS family_read_at TIMESTAMPTZ`
    await sql`
      CREATE TABLE IF NOT EXISTS family_messages (
        id TEXT PRIMARY KEY,
        visit_id TEXT,
        client_id TEXT,
        sender_name TEXT,
        sender_role TEXT,
        message TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`
      CREATE TABLE IF NOT EXISTS otp_codes (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        code TEXT NOT NULL,
        purpose TEXT DEFAULT 'login',
        expires_at TIMESTAMPTZ NOT NULL,
        used BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`
      CREATE TABLE IF NOT EXISTS drug_interactions (
        id TEXT PRIMARY KEY,
        drug_a TEXT NOT NULL,
        drug_b TEXT NOT NULL,
        severity TEXT DEFAULT 'moderate',
        description TEXT
      )
    `
  })

  await run(2, 'seed_drug_interactions', async () => {
    try {
      await sql`
        INSERT INTO drug_interactions (id, drug_a, drug_b, severity, description)
        VALUES
          ('di1', 'warfarin', 'aspirin', 'major', 'Increased bleeding risk — monitor INR closely'),
          ('di2', 'warfarin', 'ibuprofen', 'major', 'Increased bleeding risk — avoid or use acetaminophen'),
          ('di3', 'metformin', 'furosemide', 'moderate', 'May reduce metformin effectiveness — monitor glucose'),
          ('di4', 'lisinopril', 'spironolactone', 'major', 'Risk of hyperkalemia — monitor potassium levels'),
          ('di5', 'digoxin', 'furosemide', 'moderate', 'Hypokalemia increases digoxin toxicity risk'),
          ('di6', 'amiodarone', 'warfarin', 'major', 'Significantly potentiates anticoagulant effect'),
          ('di7', 'simvastatin', 'clarithromycin', 'major', 'Increased risk of rhabdomyolysis — consider alternative antibiotic'),
          ('di8', 'fluoxetine', 'tramadol', 'major', 'Serotonin syndrome risk — avoid combination if possible')
        ON CONFLICT (id) DO NOTHING
      `
    } catch { /* ignore */ }
  })

  await run(3, 'cleanup_mock_clients', async () => {
    try {
      await sql`DELETE FROM clients WHERE name IN ('Aisha Khan', 'Grace Mensah', 'Mary Johnson', 'Tom Adams')`
    } catch { /* ignore */ }
  })

  await run(4, 'performance_indexes', async () => {
    await sql`CREATE INDEX IF NOT EXISTS idx_visits_client_id ON visits(client_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_visits_status ON visits(status)`
    await sql`CREATE INDEX IF NOT EXISTS idx_sos_alerts_visit ON sos_alerts(visit_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_sos_alerts_timestamp ON sos_alerts(timestamp)`
    await sql`CREATE INDEX IF NOT EXISTS idx_scheduled_visits_carer ON scheduled_visits(carer_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_scheduled_visits_date ON scheduled_visits(visit_date)`
    await sql`CREATE INDEX IF NOT EXISTS idx_medication_logs_client ON medication_logs(client_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_medication_logs_visit ON medication_logs(visit_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_incidents_visit ON incidents(visit_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_incidents_client ON incidents(client_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_voice_memos_visit ON voice_memos(visit_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_body_map_marks_visit ON body_map_marks(visit_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_family_messages_visit ON family_messages(visit_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_task_logs_client ON task_logs(client_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_caregiver_assignments_caregiver ON caregiver_client_assignments(caregiver_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_caregiver_assignments_client ON caregiver_client_assignments(client_id)`
  })

  await run(5, 'multi_tenant_support', async () => {
    // Create tenants table
    await sql`
      CREATE TABLE IF NOT EXISTS tenants (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        domain TEXT,
        plan TEXT DEFAULT 'trial',
        settings JSONB DEFAULT '{}',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `

    // Create tenant_users junction table
    await sql`
      CREATE TABLE IF NOT EXISTS tenant_users (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'carer',
        joined_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(tenant_id, user_id)
      )
    `

    // Add tenant_id to all existing tables
    const tables = [
      'clients', 'users', 'visits', 'scheduled_visits', 'sos_alerts',
      'incidents', 'voice_memos', 'caregiver_client_assignments', 'tasks',
      'task_logs', 'medication_logs', 'body_map_marks', 'family_messages',
      'visit_drafts', 'agencies', 'drug_interactions'
    ]

    // Add tenant_id to all existing tables (use raw SQL strings — table names cannot be parameters)
    for (const table of tables) {
      try {
        await sql.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS tenant_id TEXT`)
      } catch { /* ignore if column exists */ }
    }

    // Create default tenant for existing data
    const defaultTenantId = 'default-tenant'
    await sql`
      INSERT INTO tenants (id, slug, name, plan)
      VALUES (${defaultTenantId}, 'default', 'Default Organization', 'professional')
      ON CONFLICT (id) DO NOTHING
    `

    // Migrate existing data to default tenant
    for (const table of tables) {
      try {
        await sql.query(`UPDATE ${table} SET tenant_id = '${defaultTenantId}' WHERE tenant_id IS NULL`)
      } catch { /* ignore if table doesn't exist or no rows */ }
    }

    // Add indexes for tenant queries
    for (const table of tables) {
      try {
        await sql.query(`CREATE INDEX IF NOT EXISTS idx_${table}_tenant ON ${table}(tenant_id)`)
      } catch { /* ignore */ }
    }

    await sql`CREATE INDEX IF NOT EXISTS idx_tenant_users_tenant ON tenant_users(tenant_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_tenant_users_user ON tenant_users(user_id)`
  })

  await run(6, 'invites_table', async () => {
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

  await run(7, 'audit_logs_table', async () => {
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
    // Repair pre-tenant installs: prod's audit_logs was visit-centric
    // (visit_id/carer_id/entity_type NOT NULL) and missing these columns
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
    await sql`CREATE INDEX IF NOT EXISTS idx_audit_logs_user ON audit_logs(user_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at)`
  })

  await run(8, 'password_hash_column', async () => {
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT`
  })

  await run(9, 'tenant_licensing_fields', async () => {
    await sql`ALTER TABLE tenants ADD COLUMN IF NOT EXISTS max_users INTEGER`
    await sql`ALTER TABLE tenants ADD COLUMN IF NOT EXISTS max_clients INTEGER`
    await sql`ALTER TABLE tenants ADD COLUMN IF NOT EXISTS active BOOLEAN DEFAULT TRUE`
    await sql`ALTER TABLE tenants ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ`
    await sql`ALTER TABLE tenants ADD COLUMN IF NOT EXISTS subscription_status TEXT DEFAULT 'active'`
    // Set sensible defaults based on existing plan
    await sql`UPDATE tenants SET max_users = 3 WHERE plan = 'trial' AND max_users IS NULL`
    await sql`UPDATE tenants SET max_users = 15 WHERE plan = 'professional' AND max_users IS NULL`
    await sql`UPDATE tenants SET max_users = 100 WHERE plan = 'enterprise' AND max_users IS NULL`
    await sql`UPDATE tenants SET max_users = 3 WHERE max_users IS NULL`
    await sql`UPDATE tenants SET max_clients = 10 WHERE plan = 'trial' AND max_clients IS NULL`
    await sql`UPDATE tenants SET max_clients = 100 WHERE plan = 'professional' AND max_clients IS NULL`
    await sql`UPDATE tenants SET max_clients = 500 WHERE plan = 'enterprise' AND max_clients IS NULL`
    await sql`UPDATE tenants SET max_clients = 10 WHERE max_clients IS NULL`
  })

  await run(10, 'ensure_tenant_id_columns', async () => {
    // Create default tenant for backfill
    const defaultTenantId = 'default-tenant'
    await sql`
      INSERT INTO tenants (id, slug, name, plan)
      VALUES (${defaultTenantId}, 'default', 'Default Organization', 'professional')
      ON CONFLICT (id) DO NOTHING
    `
    // Add tenant_id to all core tables
    const tables = [
      'clients', 'users', 'visits', 'scheduled_visits', 'sos_alerts',
      'incidents', 'voice_memos', 'caregiver_client_assignments', 'tasks',
      'task_logs', 'medication_logs', 'body_map_marks', 'family_messages',
      'visit_drafts', 'agencies', 'drug_interactions'
    ]
    for (const table of tables) {
      try {
        await sql.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS tenant_id TEXT`)
      } catch { /* ignore */ }
    }
    // Backfill existing rows with default tenant
    for (const table of tables) {
      try {
        await sql.query(`UPDATE ${table} SET tenant_id = '${defaultTenantId}' WHERE tenant_id IS NULL`)
      } catch { /* ignore */ }
    }
    // Ensure indexes exist
    for (const table of tables) {
      try {
        await sql.query(`CREATE INDEX IF NOT EXISTS idx_${table}_tenant ON ${table}(tenant_id)`)
      } catch { /* ignore */ }
    }
  })

  await run(11, 'fix_missing_tenant_id_columns', async () => {
    // Recovery migration: previous migrations 5 and 10 used invalid dynamic SQL
    // (${sql.query(table)}) which produced broken queries. The errors were
    // swallowed by try/catch, so tenant_id was never actually added to core tables.
    const tables = [
      'clients', 'users', 'visits', 'scheduled_visits', 'sos_alerts',
      'incidents', 'voice_memos', 'caregiver_client_assignments', 'tasks',
      'task_logs', 'medication_logs', 'body_map_marks', 'family_messages',
      'visit_drafts', 'agencies', 'drug_interactions'
    ]
    for (const table of tables) {
      try {
        await sql.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS tenant_id TEXT`)
      } catch { /* ignore if table doesn't exist or column already exists */ }
    }
    // Backfill any NULL tenant_ids with default tenant
    for (const table of tables) {
      try {
        await sql.query(`UPDATE ${table} SET tenant_id = 'default-tenant' WHERE tenant_id IS NULL`)
      } catch { /* ignore */ }
    }
    // Create indexes
    for (const table of tables) {
      try {
        await sql.query(`CREATE INDEX IF NOT EXISTS idx_${table}_tenant ON ${table}(tenant_id)`)
      } catch { /* ignore */ }
    }
  })

  await run(12, 'ensure_tenant_id_columns_v2', async () => {
    // Migration 11 was already marked as applied in the database but the code
    // that ran at that time still had the broken dynamic SQL. This migration
    // ensures the columns actually get created.
    const tables = [
      'clients', 'users', 'visits', 'scheduled_visits', 'sos_alerts',
      'incidents', 'voice_memos', 'caregiver_client_assignments', 'tasks',
      'task_logs', 'medication_logs', 'body_map_marks', 'family_messages',
      'visit_drafts', 'agencies', 'drug_interactions'
    ]
    for (const table of tables) {
      try {
        await sql.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS tenant_id TEXT`)
      } catch { /* ignore if table doesn't exist or column already exists */ }
    }
    for (const table of tables) {
      try {
        await sql.query(`UPDATE ${table} SET tenant_id = 'default-tenant' WHERE tenant_id IS NULL`)
      } catch { /* ignore */ }
    }
    for (const table of tables) {
      try {
        await sql.query(`CREATE INDEX IF NOT EXISTS idx_${table}_tenant ON ${table}(tenant_id)`)
      } catch { /* ignore */ }
    }
  })

  await run(13, 'link_orphaned_users_to_carei', async () => {
    // Find or create the 'carei' tenant
    let careiRows = await sql`SELECT id FROM tenants WHERE slug = 'carei' LIMIT 1` as any[]
    let careiTenantId = careiRows[0]?.id
    if (!careiTenantId) {
      careiTenantId = 'tenant-carei'
      await sql`
        INSERT INTO tenants (id, slug, name, plan)
        VALUES (${careiTenantId}, 'carei', 'Carei', 'professional')
        ON CONFLICT (slug) DO NOTHING
      `
      const t = await sql`SELECT id FROM tenants WHERE slug = 'carei' LIMIT 1` as any[]
      careiTenantId = t[0]?.id
    }
    if (!careiTenantId) return

    // Link all users not in tenant_users to the carei tenant
    const orphaned = await sql`
      SELECT u.id, u.role FROM users u
      LEFT JOIN tenant_users tu ON u.id = tu.user_id
      WHERE tu.user_id IS NULL
    ` as any[]

    for (const user of orphaned) {
      const tuId = 'tu-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7)
      await sql`
        INSERT INTO tenant_users (id, tenant_id, user_id, role)
        VALUES (${tuId}, ${careiTenantId}, ${user.id}, ${user.role || 'carer'})
        ON CONFLICT (tenant_id, user_id) DO NOTHING
      `
    }

    // Backfill users.tenant_id
    const client = getClient()
    await client.connect()
    try {
      await client.query(`UPDATE users SET tenant_id = '${careiTenantId}' WHERE tenant_id IS NULL OR tenant_id = ''`)
    } finally {
      await client.end()
    }
  })

  await run(14, 'create_tenant_id_columns_with_client', async () => {
    // Previous migrations 10-12 used broken dynamic SQL that silently failed
    // with @neondatabase/serverless v1.1.0 (neon() only supports tagged templates).
    const client = getClient()
    await client.connect()
    try {
      const tables = [
        'clients', 'users', 'visits', 'scheduled_visits', 'sos_alerts',
        'incidents', 'voice_memos', 'caregiver_client_assignments', 'tasks',
        'task_logs', 'medication_logs', 'body_map_marks', 'family_messages',
        'visit_drafts', 'agencies', 'drug_interactions'
      ]
      for (const table of tables) {
        try {
          await client.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS tenant_id TEXT`)
        } catch { /* ignore if table doesn't exist or column already exists */ }
        try {
          await client.query(`UPDATE ${table} SET tenant_id = 'default-tenant' WHERE tenant_id IS NULL`)
        } catch { /* ignore */ }
        try {
          await client.query(`CREATE INDEX IF NOT EXISTS idx_${table}_tenant ON ${table}(tenant_id)`)
        } catch { /* ignore */ }
      }
    } finally {
      await client.end()
    }
  })

  await run(15, 'fix_clients_missing_columns', async () => {
    // Some columns were missing from clients table causing 500 on create
    await sql`ALTER TABLE clients ADD COLUMN IF NOT EXISTS allergies TEXT`
    await sql`ALTER TABLE clients ADD COLUMN IF NOT EXISTS dysphagia_protocol TEXT`
    await sql`ALTER TABLE clients ADD COLUMN IF NOT EXISTS support_framework TEXT`
    await sql`ALTER TABLE clients ADD COLUMN IF NOT EXISTS communication_guidance TEXT`
    await sql`ALTER TABLE clients ADD COLUMN IF NOT EXISTS mobility TEXT`
    await sql`ALTER TABLE clients ADD COLUMN IF NOT EXISTS care_cues JSONB`
    await sql`ALTER TABLE clients ADD COLUMN IF NOT EXISTS bp_baseline_systolic INTEGER`
    await sql`ALTER TABLE clients ADD COLUMN IF NOT EXISTS bp_baseline_diastolic INTEGER`
  })

  await run(16, 'composite_indexes_for_tenant_queries', async () => {
    // Composite indexes for the most common tenant-scoped queries
    await sql`CREATE INDEX IF NOT EXISTS idx_visits_tenant_status ON visits(tenant_id, status)`
    await sql`CREATE INDEX IF NOT EXISTS idx_visits_tenant_submitted ON visits(tenant_id, submitted_at DESC)`
    await sql`CREATE INDEX IF NOT EXISTS idx_scheduled_visits_tenant_carer_date ON scheduled_visits(tenant_id, carer_id, visit_date)`
    await sql`CREATE INDEX IF NOT EXISTS idx_caregiver_assignments_tenant_caregiver ON caregiver_client_assignments(tenant_id, caregiver_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_incidents_tenant_resolved ON incidents(tenant_id, resolved)`
    await sql`CREATE INDEX IF NOT EXISTS idx_sos_alerts_tenant_resolved ON sos_alerts(tenant_id, resolved)`
    await sql`CREATE INDEX IF NOT EXISTS idx_task_logs_tenant_client ON task_logs(tenant_id, client_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_medication_logs_tenant_client ON medication_logs(tenant_id, client_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_body_map_marks_tenant_visit ON body_map_marks(tenant_id, visit_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_family_messages_tenant_client ON family_messages(tenant_id, client_id)`
  })

  await run(17, 'add_users_biometrics_columns', async () => {
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS biometrics_enabled BOOLEAN DEFAULT FALSE`
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS webauthn_credential TEXT`
  })

  await run(18, 'hash_plaintext_pins', async () => {
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_hash TEXT`
    // Hash existing plaintext 4-digit PINs
    const { hashCredential } = await import('./hash.js')
    const usersWithPin = await sql`SELECT id, pin FROM users WHERE pin IS NOT NULL AND pin <> ''` as any[]
    for (const u of usersWithPin) {
      if (u.pin && /^\d{4}$/.test(u.pin)) {
        const hashed = await hashCredential(u.pin)
        await sql`UPDATE users SET pin_hash = ${hashed} WHERE id = ${u.id}`
      }
    }
  })

  await run(19, 'add_password_hash_scrypt_column', async () => {
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash_scrypt TEXT`
  })

  await run(20, 'add_token_hash_and_expiry', async () => {
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS token_hash TEXT`
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS token_expires_at TIMESTAMPTZ`
  })

  await run(21, 'drop_pin_not_null', async () => {
    // pin_hash is now the canonical hashed column; plaintext pin column
    // must be nullable so login can clear it and register can omit it.
    await sql`ALTER TABLE users ALTER COLUMN pin DROP NOT NULL`
  })

  await run(22, 'create_care_plans_table', async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS care_plans (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL,
        created_by TEXT REFERENCES users(id),
        updated_by TEXT REFERENCES users(id),
        status TEXT NOT NULL DEFAULT 'draft',
        version INTEGER NOT NULL DEFAULT 1,
        objectives TEXT[],
        preventive TEXT[],
        risks TEXT[],
        post_med TEXT[],
        last_review TEXT[],
        pbs_triggers TEXT[],
        safety_plan TEXT[],
        pbs_calm_signs TEXT[],
        pbs_calm_actions TEXT[],
        pbs_anxious_signs TEXT[],
        pbs_anxious_actions TEXT[],
        pbs_risk_signs TEXT[],
        pbs_risk_actions TEXT[],
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        published_at TIMESTAMPTZ
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_care_plans_client ON care_plans(client_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_care_plans_tenant ON care_plans(tenant_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_care_plans_status ON care_plans(status)`
  })

  await run(23, 'add_tenant_price_per_carer', async () => {
    await sql`ALTER TABLE tenants ADD COLUMN IF NOT EXISTS price_per_carer NUMERIC(10,2)`
    await sql`ALTER TABLE tenants ADD COLUMN IF NOT EXISTS billing_model TEXT DEFAULT 'per-carer'`
  })

  await run(24, 'add_email_verified_to_users', async () => {
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN DEFAULT FALSE`
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_verified BOOLEAN DEFAULT FALSE`
    // Backfill: mark all existing users as email_verified since they already registered
    await sql`UPDATE users SET email_verified = TRUE WHERE email_verified IS NULL`
  })

  await run(25, 'add_published_at_to_care_plans', async () => {
    await sql`ALTER TABLE care_plans ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ`
  })

  await run(27, 'add_refresh_token_columns', async () => {
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS refresh_token_hash TEXT`
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS refresh_token_expires_at TIMESTAMPTZ`
  })

  await run(26, 'create_family_members_table', async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS family_members (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        client_id TEXT NOT NULL,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        phone TEXT,
        relationship TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'secondary',
        permissions TEXT[] DEFAULT '{}',
        pin_hash TEXT,
        token_hash TEXT,
        token_expires_at TIMESTAMPTZ,
        is_active BOOLEAN DEFAULT TRUE,
        invited_by TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        last_login TIMESTAMPTZ
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_family_members_tenant ON family_members(tenant_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_family_members_client ON family_members(client_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_family_members_email ON family_members(email)`
  })

  await run(28, 'create_plans_table', async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS plans (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        max_users INTEGER NOT NULL,
        max_clients INTEGER NOT NULL,
        price_per_carer NUMERIC(10,2) DEFAULT 0,
        billing_model TEXT DEFAULT 'per-carer',
        is_default BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`
      INSERT INTO plans (id, slug, name, max_users, max_clients, price_per_carer, billing_model, is_default)
      VALUES
        ('plan-trial', 'trial', 'Starter', 5, 10, 8, 'per-carer', TRUE),
        ('plan-professional', 'professional', 'Professional', 25, 50, 14, 'per-carer', FALSE),
        ('plan-enterprise', 'enterprise', 'Enterprise', 100, 500, 0, 'custom', FALSE)
      ON CONFLICT (slug) DO NOTHING
    `
  })

  // Safety net: ensure multi-tenant tables exist even if migration tracking was inconsistent
  await sql`
    CREATE TABLE IF NOT EXISTS tenants (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      domain TEXT,
      plan TEXT DEFAULT 'trial',
      max_users INTEGER,
      max_clients INTEGER,
      active BOOLEAN DEFAULT TRUE,
      expires_at TIMESTAMPTZ,
      subscription_status TEXT DEFAULT 'active',
      price_per_carer NUMERIC(10,2),
      billing_model TEXT DEFAULT 'per-carer',
      settings JSONB DEFAULT '{}',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `
  await sql`
    CREATE TABLE IF NOT EXISTS tenant_users (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'carer',
      joined_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(tenant_id, user_id)
    )
  `
  await sql`CREATE INDEX IF NOT EXISTS idx_tenant_users_tenant ON tenant_users(tenant_id)`
  await sql`CREATE INDEX IF NOT EXISTS idx_tenant_users_user ON tenant_users(user_id)`
  await sql`
    CREATE TABLE IF NOT EXISTS family_members (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT,
      relationship TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'secondary',
      permissions TEXT[] DEFAULT '{}',
      pin_hash TEXT,
      token_hash TEXT,
      token_expires_at TIMESTAMPTZ,
      is_active BOOLEAN DEFAULT TRUE,
      invited_by TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      last_login TIMESTAMPTZ
    )
  `
  await sql`CREATE INDEX IF NOT EXISTS idx_family_members_tenant ON family_members(tenant_id)`
  await sql`CREATE INDEX IF NOT EXISTS idx_family_members_client ON family_members(client_id)`
  await sql`CREATE INDEX IF NOT EXISTS idx_family_members_email ON family_members(email)`

  await run(29, 'add_evv_geo_columns', async () => {
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS clock_in_lat DOUBLE PRECISION`
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS clock_in_lng DOUBLE PRECISION`
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS clock_in_accuracy DOUBLE PRECISION`
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS geo_verified BOOLEAN DEFAULT FALSE`
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS geo_distance_m INTEGER`
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS geo_override_reason TEXT`
  })

  await run(30, 'add_evv_tag_scan_columns', async () => {
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS tag_scan_id TEXT`
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS tag_scan_method TEXT`
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS tag_scanned_at TIMESTAMPTZ`
    await sql`ALTER TABLE visits ADD COLUMN IF NOT EXISTS tag_verified BOOLEAN DEFAULT FALSE`
    await sql`ALTER TABLE clients ADD COLUMN IF NOT EXISTS tag_id TEXT`
  })

  await run(31, 'add_recurrence_end_date', async () => {
    await sql`ALTER TABLE scheduled_visits ADD COLUMN IF NOT EXISTS recurrence_end_date DATE`
    await sql`ALTER TABLE scheduled_visits ADD COLUMN IF NOT EXISTS recurrence_parent_id TEXT`
  })

  await run(32, 'create_device_wipe_commands', async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS device_wipe_commands (
        id TEXT PRIMARY KEY,
        tenant_id TEXT,
        device_id TEXT NOT NULL,
        user_id TEXT,
        issued_by TEXT,
        reason TEXT,
        status TEXT DEFAULT 'pending',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        executed_at TIMESTAMPTZ
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_wipe_device ON device_wipe_commands(device_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_wipe_status ON device_wipe_commands(status)`
    await sql`CREATE INDEX IF NOT EXISTS idx_wipe_tenant ON device_wipe_commands(tenant_id)`
  })

  await run(33, 'create_data_retention_policies', async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS data_retention_policies (
        id TEXT PRIMARY KEY,
        tenant_id TEXT UNIQUE,
        visit_draft_retention_days INT DEFAULT 30,
        completed_visit_retention_days INT DEFAULT 365,
        medication_log_retention_days INT DEFAULT 365,
        incident_retention_days INT DEFAULT 2555,
        voice_memo_retention_days INT DEFAULT 90,
        offline_queue_retention_hours INT DEFAULT 72,
        auto_purge_enabled BOOLEAN DEFAULT TRUE,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
  })

  await run(34, 'create_carer_availability', async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS carer_availability (
        id TEXT PRIMARY KEY,
        tenant_id TEXT,
        carer_id TEXT NOT NULL,
        day_of_week INT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        is_available BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_avail_carer ON carer_availability(carer_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_avail_tenant ON carer_availability(tenant_id)`

    await sql`
      CREATE TABLE IF NOT EXISTS leave_requests (
        id TEXT PRIMARY KEY,
        tenant_id TEXT,
        carer_id TEXT NOT NULL,
        carer_name TEXT,
        leave_type TEXT NOT NULL,
        start_date DATE NOT NULL,
        end_date DATE NOT NULL,
        reason TEXT,
        status TEXT DEFAULT 'pending',
        reviewed_by TEXT,
        reviewed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_leave_carer ON leave_requests(carer_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_leave_status ON leave_requests(status)`
    await sql`CREATE INDEX IF NOT EXISTS idx_leave_tenant ON leave_requests(tenant_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_leave_dates ON leave_requests(start_date, end_date)`
  })

  await run(35, 'create_travel_logs', async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS travel_logs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT,
        carer_id TEXT NOT NULL,
        from_client_id TEXT,
        from_client_name TEXT,
        from_address TEXT,
        to_client_id TEXT,
        to_client_name TEXT,
        to_address TEXT,
        visit_date DATE NOT NULL,
        distance_meters REAL,
        travel_time_seconds INT,
        estimated_mode TEXT DEFAULT 'driving',
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_travel_carer ON travel_logs(carer_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_travel_date ON travel_logs(visit_date)`
    await sql`CREATE INDEX IF NOT EXISTS idx_travel_tenant ON travel_logs(tenant_id)`
  })

  await run(36, 'create_clash_detection_settings', async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS clash_detection_settings (
        id TEXT PRIMARY KEY,
        tenant_id TEXT UNIQUE,
        min_gap_minutes INT DEFAULT 15,
        check_travel_time BOOLEAN DEFAULT FALSE,
        allow_override BOOLEAN DEFAULT TRUE,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
  })

  await run(37, 'create_dbs_checks', async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS dbs_checks (
        id TEXT PRIMARY KEY,
        tenant_id TEXT,
        carer_id TEXT NOT NULL,
        carer_name TEXT,
        dbs_type TEXT DEFAULT 'standard',
        dbs_number TEXT,
        issue_date DATE,
        expiry_date DATE,
        status TEXT DEFAULT 'valid',
        update_service BOOLEAN DEFAULT FALSE,
        update_service_last_checked DATE,
        notes TEXT,
        document_url TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_dbs_carer ON dbs_checks(carer_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_dbs_expiry ON dbs_checks(expiry_date)`
    await sql`CREATE INDEX IF NOT EXISTS idx_dbs_tenant ON dbs_checks(tenant_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_dbs_status ON dbs_checks(status)`
  })

  await run(38, 'create_training_certifications', async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS training_certifications (
        id TEXT PRIMARY KEY,
        tenant_id TEXT,
        carer_id TEXT NOT NULL,
        carer_name TEXT,
        course_name TEXT NOT NULL,
        category TEXT,
        provider TEXT,
        completion_date DATE,
        expiry_date DATE,
        certificate_number TEXT,
        status TEXT DEFAULT 'valid',
        score TEXT,
        notes TEXT,
        document_url TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_train_carer ON training_certifications(carer_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_train_expiry ON training_certifications(expiry_date)`
    await sql`CREATE INDEX IF NOT EXISTS idx_train_tenant ON training_certifications(tenant_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_train_category ON training_certifications(category)`
    await sql`CREATE INDEX IF NOT EXISTS idx_train_status ON training_certifications(status)`
  })

  await run(39, 'create_right_to_work', async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS right_to_work_checks (
        id TEXT PRIMARY KEY,
        tenant_id TEXT,
        carer_id TEXT NOT NULL,
        carer_name TEXT,
        check_type TEXT,
        passport_number TEXT,
        passport_expiry DATE,
        share_code TEXT,
        share_code_expiry DATE,
        nationality TEXT,
        visa_type TEXT,
        visa_expiry DATE,
        work_restriction TEXT,
        document_urls JSONB,
        verification_status TEXT DEFAULT 'pending',
        verified_by TEXT,
        verified_at TIMESTAMPTZ,
        notes TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_rtw_carer ON right_to_work_checks(carer_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_rtw_status ON right_to_work_checks(verification_status)`
    await sql`CREATE INDEX IF NOT EXISTS idx_rtw_tenant ON right_to_work_checks(tenant_id)`
  })

  await run(40, 'create_supervisions', async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS supervisions (
        id TEXT PRIMARY KEY,
        tenant_id TEXT,
        carer_id TEXT NOT NULL,
        carer_name TEXT,
        manager_id TEXT,
        manager_name TEXT,
        type TEXT NOT NULL DEFAULT 'supervision',
        scheduled_date DATE NOT NULL,
        scheduled_time TEXT,
        duration_minutes INT DEFAULT 60,
        location TEXT,
        status TEXT DEFAULT 'scheduled',
        agenda TEXT,
        notes TEXT,
        action_items JSONB,
        rating INT,
        completed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_sup_carer ON supervisions(carer_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_sup_date ON supervisions(scheduled_date)`
    await sql`CREATE INDEX IF NOT EXISTS idx_sup_tenant ON supervisions(tenant_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_sup_status ON supervisions(status)`
  })

  await run(41, 'create_messages', async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        tenant_id TEXT,
        participant1_id TEXT NOT NULL,
        participant1_name TEXT,
        participant1_role TEXT,
        participant2_id TEXT NOT NULL,
        participant2_name TEXT,
        participant2_role TEXT,
        last_message TEXT,
        last_message_at TIMESTAMPTZ,
        unread_count_1 INT DEFAULT 0,
        unread_count_2 INT DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_conv_p1 ON conversations(participant1_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_conv_p2 ON conversations(participant2_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_conv_tenant ON conversations(tenant_id)`

    await sql`
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        tenant_id TEXT,
        conversation_id TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        sender_name TEXT,
        sender_role TEXT,
        body TEXT NOT NULL,
        priority TEXT DEFAULT 'normal',
        read_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `
    await sql`CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conversation_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_msg_sender ON messages(sender_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_msg_tenant ON messages(tenant_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_msg_created ON messages(created_at)`
  })

  await run(42, 'vision_parity_tables', async () => {
    // Persisted AI-generated documents (incident reports, assessment summaries, letters)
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

    // Persisted AI reports for managers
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

    // Per-client key/value settings (family update consent lives here as
    // key 'family_update_consent' — referenced by anthropic/family-update.ts)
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
    // Repair pre-migration installs: id used to be INTEGER + sequence and
    // updated_by did not exist (family-consent INSERTs failed in prod)
    await sql`ALTER TABLE IF EXISTS client_settings ADD COLUMN IF NOT EXISTS updated_by TEXT`
    await sql`ALTER TABLE IF EXISTS client_settings ALTER COLUMN id DROP DEFAULT`
    await sql`ALTER TABLE IF EXISTS client_settings ALTER COLUMN id TYPE TEXT USING id::text`

    // Append-only security event log (no PINs/tokens/care content in metadata)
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

    // Carer attribution on visits
    await sql`ALTER TABLE IF EXISTS visits ADD COLUMN IF NOT EXISTS carer_id TEXT`
    await sql`ALTER TABLE IF EXISTS visits ADD COLUMN IF NOT EXISTS carer_name TEXT`

    // Per-account brute-force lockout (survives restarts, unlike the IP rate limiter)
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

    // Copilot conversation sessions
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

    // Account deactivation marker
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
}

const ALLOWED_ORIGINS = [
  'https://carei-app.vercel.app',
  'https://carei.co.uk',
  'https://careiapp.com',
  'https://www.careiapp.com',
  'http://localhost:5173',
  'http://localhost:3000',
  'https://localhost',
  'https://capacitor',
  'capacitor://localhost',
  'http://localhost',
]

export function setCors(req: any, res: any) {
  const origin = req.headers?.origin || ''
  const allowed = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]
  res.setHeader('Access-Control-Allow-Origin', allowed)
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Tenant-Slug')
  res.setHeader('Access-Control-Allow-Credentials', 'true')
  res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload')
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://carei-app.vercel.app https://careiapp.com https://www.careiapp.com; img-src 'self' data: blob:; font-src 'self';")
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
}

export function getAuthToken(req: any): string {
  const authHeader = req.headers?.authorization || ''
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/)
  if (bearerMatch) return bearerMatch[1]
  const cookie = req.headers?.cookie || ''
  const match = cookie.match(/carei_token=([^;]+)/)
  return match ? match[1] : ''
}

export async function getUserFromToken(sql: any, token: string): Promise<{ id: string; name: string; role: string; email: string } | null> {
  // Primary: indexed lookup on deterministic token key — O(1), one scrypt
  // verification instead of scanning every user's hash per request
  const lookupRows = await sql`
    SELECT id, name, role, email, token_hash, token_expires_at
    FROM users
    WHERE token_lookup = ${tokenLookup(token)}
    LIMIT 1
  ` as any[]
  if (lookupRows[0]) {
    const u = lookupRows[0]
    const valid = await verifyToken(token, u.token_hash)
    if (valid && (!u.token_expires_at || new Date(u.token_expires_at) >= new Date())) {
      return { id: u.id, name: u.name, role: u.role, email: u.email }
    }
  }

  // Fallback: scan for sessions issued before migration 47 backfilled
  // token_lookup. Bounded — remove once legacy sessions have all expired.
  const hashedUsers = await sql`
    SELECT id, name, role, email, token_hash, token_expires_at
    FROM users
    WHERE token_hash IS NOT NULL AND token_lookup IS NULL
  ` as any[]

  for (const u of hashedUsers) {
    const valid = await verifyToken(token, u.token_hash)
    if (valid) {
      if (u.token_expires_at && new Date(u.token_expires_at) < new Date()) {
        continue // expired
      }
      return { id: u.id, name: u.name, role: u.role, email: u.email }
    }
  }

  // Fallback: plaintext token during transition (migration 20 will backfill)
  const rows = await sql`SELECT id, name, role, email FROM users WHERE token = ${token} LIMIT 1` as any[]
  return rows[0] ? { id: rows[0].id, name: rows[0].name, role: rows[0].role, email: rows[0].email } : null
}

// Multi-tenant helpers
export function getTenantSlug(req: any): string | null {
  // Check header first (for API requests)
  const headerSlug = req.headers?.['x-tenant-slug']
  if (headerSlug) return headerSlug

  // Check query param
  const querySlug = req.query?.tenantSlug
  if (querySlug) return querySlug

  // Check URL path (for SSR/Vercel paths like /api/tenant/:slug/...)
  const path = req.url || ''
  const match = path.match(/\/tenant\/([^\/]+)/)
  if (match) return match[1]

  return null
}

export async function getTenantFromSlug(slug: string): Promise<{ id: string; slug: string; name: string; price_per_carer?: number; billing_model?: string } | null> {
  const sql = getSql()
  const rows = await sql`SELECT id, slug, name, price_per_carer, billing_model FROM tenants WHERE slug = ${slug}`
  return rows[0] as any || null
}

export async function logAuditEvent(data: {
  userId?: string
  tenantId?: string
  action: string
  resource?: string
  ipAddress?: string
  userAgent?: string
  statusCode?: number
  details?: any
}): Promise<void> {
  try {
    const sql = getSql()
    const id = `audit-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    await sql`
      INSERT INTO audit_logs (id, user_id, tenant_id, action, resource, ip_address, user_agent, status_code, details)
      VALUES (
        ${id},
        ${data.userId || null},
        ${data.tenantId || null},
        ${data.action},
        ${data.resource || null},
        ${data.ipAddress || null},
        ${data.userAgent || null},
        ${data.statusCode || null},
        ${data.details ? JSON.stringify(data.details) : null}
      )
    `
  } catch (err: any) {
    console.error('Audit log error:', err.message)
  }
}

export async function logSecurityEvent(data: {
  tenantId?: string | null
  eventType: string
  actorId?: string | null
  actorEmail?: string | null
  subjectEmail?: string | null
  deviceId?: string | null
  metadata?: Record<string, unknown>
}): Promise<void> {
  try {
    const sql = getSql()
    const id = `sec-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    await sql`
      INSERT INTO security_events (id, tenant_id, event_type, actor_id, actor_email, subject_email, device_id, metadata)
      VALUES (
        ${id},
        ${data.tenantId || null},
        ${data.eventType},
        ${data.actorId || null},
        ${data.actorEmail?.toLowerCase().trim() || null},
        ${data.subjectEmail?.toLowerCase().trim() || null},
        ${data.deviceId || null},
        ${data.metadata ? JSON.stringify(data.metadata) : null}
      )
    `
  } catch (err: any) {
    console.error('Security event log error:', err.message)
  }
}

export async function getUserTenants(userId: string): Promise<Array<{ tenantId: string; slug: string; name: string; role: string }>> {
  const sql = getSql()
  try {
    const rows = await sql`
      SELECT t.id as tenant_id, t.slug, t.name, tu.role
      FROM tenant_users tu
      JOIN tenants t ON t.id = tu.tenant_id
      WHERE tu.user_id = ${userId}
      ORDER BY tu.joined_at DESC
    `
    return (rows as any[]).map(r => ({
      tenantId: r.tenant_id,
      slug: r.slug,
      name: r.name,
      role: r.role
    }))
  } catch (err: any) {
    if (err.message?.includes('relation "tenant_users" does not exist') || err.message?.includes('relation "tenants" does not exist')) {
      return []
    }
    throw err
  }
}

export async function verifyTenantAccess(userId: string, tenantId: string): Promise<{ role: string; hasAccess: boolean }> {
  const sql = getSql()
  const rows = await sql`
    SELECT role FROM tenant_users
    WHERE user_id = ${userId} AND tenant_id = ${tenantId}
    LIMIT 1
  `
  if (rows.length === 0) return { role: '', hasAccess: false }
  return { role: (rows[0] as any).role, hasAccess: true }
}

export async function createTenant(data: { slug: string; name: string; domain?: string; plan?: string }): Promise<{ id: string }> {
  const sql = getSql()
  const id = `tenant-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  await sql`
    INSERT INTO tenants (id, slug, name, domain, plan)
    VALUES (${id}, ${data.slug}, ${data.name}, ${data.domain || null}, ${data.plan || 'trial'})
  `
  return { id }
}

export async function addUserToTenant(userId: string, tenantId: string, role: string = 'carer'): Promise<void> {
  const sql = getSql()
  const id = `tu-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  await sql`
    INSERT INTO tenant_users (id, tenant_id, user_id, role)
    VALUES (${id}, ${tenantId}, ${userId}, ${role})
    ON CONFLICT (tenant_id, user_id) DO UPDATE SET role = ${role}
  `
  // Backfill primary tenant so tenant-scoped user listings see this member
  await sql`
    UPDATE users SET tenant_id = ${tenantId}
    WHERE id = ${userId} AND (tenant_id IS NULL OR tenant_id = '')
  `
}

export async function getTenantMemberCount(tenantId: string): Promise<number> {
  const sql = getSql()
  const rows = await sql`SELECT COUNT(*) as count FROM tenant_users WHERE tenant_id = ${tenantId}` as any[]
  return parseInt(rows[0]?.count || '0', 10)
}

export async function getTenantClientCount(tenantId: string): Promise<number> {
  const sql = getSql()
  const rows = await sql`SELECT COUNT(*) as count FROM clients WHERE tenant_id = ${tenantId}` as any[]
  return parseInt(rows[0]?.count || '0', 10)
}

export async function getTenantVisitCount(tenantId: string): Promise<number> {
  const sql = getSql()
  const rows = await sql`SELECT COUNT(*) as count FROM visits WHERE tenant_id = ${tenantId}` as any[]
  return parseInt(rows[0]?.count || '0', 10)
}

export async function getTenantMembers(tenantId: string): Promise<Array<{ id: string; name: string; email: string; role: string; joined_at: string }>> {
  const sql = getSql()
  const rows = await sql`
    SELECT u.id, u.name, u.email, tu.role, tu.joined_at
    FROM tenant_users tu
    JOIN users u ON u.id = tu.user_id
    WHERE tu.tenant_id = ${tenantId}
    ORDER BY tu.joined_at DESC
  ` as any[]
  return rows.map(r => ({
    id: r.id,
    name: r.name,
    email: r.email,
    role: r.role,
    joined_at: r.joined_at,
  }))
}

export async function getTenantStats(tenantId: string): Promise<{
  user_count: number
  client_count: number
  visit_count: number
  active_today: number
}> {
  const sql = getSql()

  const today = new Date().toISOString().split('T')[0]
  let user_count = 0, client_count = 0, visit_count = 0, active_today = 0
  try {
    const u = await sql`SELECT COUNT(*) as count FROM tenant_users WHERE tenant_id = ${tenantId}` as any[]
    user_count = parseInt(u[0]?.count || '0', 10)
  } catch { user_count = 0 }
  try {
    const c = await sql`SELECT COUNT(*) as count FROM clients WHERE tenant_id = ${tenantId}` as any[]
    client_count = parseInt(c[0]?.count || '0', 10)
  } catch { client_count = 0 }
  try {
    const v = await sql`SELECT COUNT(*) as count FROM visits WHERE tenant_id = ${tenantId}` as any[]
    visit_count = parseInt(v[0]?.count || '0', 10)
  } catch { visit_count = 0 }
  try {
    const a = await sql`SELECT COUNT(*) as count FROM visits WHERE tenant_id = ${tenantId} AND DATE(clock_in_at) = ${today}` as any[]
    active_today = parseInt(a[0]?.count || '0', 10)
  } catch { active_today = 0 }

  return { user_count, client_count, visit_count, active_today }
}

export async function getAllTenantsWithStats(): Promise<Array<{
  id: string
  slug: string
  name: string
  plan: string
  active: boolean
  max_users: number
  max_clients: number
  subscription_status: string
  price_per_carer: number | null
  billing_model: string
  user_count: number
  client_count: number
  visit_count: number
  created_at: string
}>> {
  const sql = getSql()

  // Fetch tenants first; if subqueries fail due to missing tenant_id columns,
  // fall back to basic tenant list and query counts separately.
  let tenantRows: any[]
  try {
    tenantRows = await sql`
      SELECT t.*,
        (SELECT COUNT(*) FROM tenant_users WHERE tenant_id = t.id) as user_count,
        (SELECT COUNT(*) FROM clients WHERE tenant_id = t.id) as client_count,
        (SELECT COUNT(*) FROM visits WHERE tenant_id = t.id) as visit_count
      FROM tenants t
      ORDER BY t.created_at DESC
    ` as any[]
  } catch {
    // tenant_id columns may be missing; fetch basic tenant list
    tenantRows = await sql`SELECT * FROM tenants ORDER BY created_at DESC` as any[]
  }

  // If subqueries didn't run, fetch counts separately with parameterized queries
  const needsCounts = tenantRows.length > 0 && tenantRows[0].user_count === undefined
  if (needsCounts) {
    for (const t of tenantRows) {
      try {
        const u = await sql`SELECT COUNT(*) as count FROM tenant_users WHERE tenant_id = ${t.id}` as any[]
        t.user_count = parseInt(u[0]?.count || '0', 10)
      } catch { t.user_count = 0 }
      try {
        const c = await sql`SELECT COUNT(*) as count FROM clients WHERE tenant_id = ${t.id}` as any[]
        t.client_count = parseInt(c[0]?.count || '0', 10)
      } catch { t.client_count = 0 }
      try {
        const v = await sql`SELECT COUNT(*) as count FROM visits WHERE tenant_id = ${t.id}` as any[]
        t.visit_count = parseInt(v[0]?.count || '0', 10)
      } catch { t.visit_count = 0 }
    }
  }

  return tenantRows.map(r => ({
    id: r.id,
    slug: r.slug,
    name: r.name,
    plan: r.plan,
    active: r.active ?? true,
    max_users: r.max_users ?? 3,
    max_clients: r.max_clients ?? 10,
    subscription_status: r.subscription_status ?? 'active',
    price_per_carer: r.price_per_carer ? parseFloat(r.price_per_carer) : null,
    billing_model: r.billing_model ?? 'per-carer',
    user_count: parseInt(r.user_count || '0', 10),
    client_count: parseInt(r.client_count || '0', 10),
    visit_count: parseInt(r.visit_count || '0', 10),
    created_at: r.created_at,
  }))
}

// Tenant middleware for API endpoints
export async function withTenant(
  req: any,
  res: any,
  handler: (context: { tenantId: string; userId: string; role: string; sql: ReturnType<typeof getSql> }) => Promise<void>
): Promise<void> {
  const sql = getSql()

  // Extract tenant slug from request
  const tenantSlug = getTenantSlug(req)
  if (!tenantSlug) {
    res.status(400).json({ error: 'Tenant slug required. Provide via X-Tenant-Slug header or URL path.' })
    return
  }

  // Get tenant by slug
  const tenant = await getTenantFromSlug(tenantSlug)
  if (!tenant) {
    await logAuditEvent({
      action: 'tenant_not_found',
      resource: req.url,
      ipAddress: req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress,
      userAgent: req.headers?.['user-agent'],
      statusCode: 404,
      details: { slug: tenantSlug }
    })
    res.status(404).json({ error: 'Tenant not found' })
    return
  }

  // Extract user from token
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

  // Verify user has access to this tenant
  const access = await verifyTenantAccess(user.id, tenant.id)
  if (!access.hasAccess) {
    await logAuditEvent({
      userId: user.id,
      tenantId: tenant.id,
      action: 'cross_tenant_access_attempt',
      resource: req.url,
      ipAddress: req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress,
      userAgent: req.headers?.['user-agent'],
      statusCode: 403,
      details: { method: req.method, slug: tenantSlug }
    })
    res.status(403).json({ error: 'Access denied for this organization' })
    return
  }

  // Execute handler with tenant context
  await handler({ tenantId: tenant.id, userId: user.id, role: access.role, sql })
}

// Simple in-memory rate limiter (resets every 60s, not persisted across cold starts)
const rateLimitStore = new Map<string, { count: number; resetAt: number }>()

export function checkRateLimit(req: any, key: string, maxRequests: number, windowMs = 60000): { allowed: boolean; retryAfter?: number } {
  const clientIp = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown'
  const storeKey = `${clientIp}:${key}`
  const now = Date.now()
  const entry = rateLimitStore.get(storeKey)

  if (!entry || now > entry.resetAt) {
    rateLimitStore.set(storeKey, { count: 1, resetAt: now + windowMs })
    return { allowed: true }
  }

  if (entry.count >= maxRequests) {
    const retryAfter = Math.ceil((entry.resetAt - now) / 1000)
    return { allowed: false, retryAfter }
  }

  entry.count++
  return { allowed: true }
}

// Per-account lockout — complements the IP rate limiter above, which an
// attacker can bypass by rotating IPs. 5 consecutive failures on the same
// account locks it for 15 minutes (persisted in login_attempts).
const LOCKOUT_MAX_FAILURES = 5
const LOCKOUT_MINUTES = 15

export async function checkAccountLock(email: string, purpose = 'login'): Promise<{ locked: boolean; retryAfter?: number }> {
  const sql = getSql()
  const rows = await sql`
    SELECT locked_until FROM login_attempts
    WHERE email = ${email.toLowerCase()} AND purpose = ${purpose}
  ` as any[]
  const lockedUntil = rows[0]?.locked_until ? new Date(rows[0].locked_until).getTime() : 0
  if (lockedUntil > Date.now()) {
    return { locked: true, retryAfter: Math.ceil((lockedUntil - Date.now()) / 1000) }
  }
  return { locked: false }
}

export async function recordLoginFailure(email: string, purpose = 'login'): Promise<{ locked: boolean; retryAfter?: number }> {
  const sql = getSql()
  const normalized = email.toLowerCase()
  const rows = await sql`
    SELECT failures, locked_until FROM login_attempts
    WHERE email = ${normalized} AND purpose = ${purpose}
  ` as any[]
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

export async function clearLoginFailures(email: string, purpose = 'login'): Promise<void> {
  const sql = getSql()
  await sql`
    DELETE FROM login_attempts WHERE email = ${email.toLowerCase()} AND purpose = ${purpose}
  `
}
