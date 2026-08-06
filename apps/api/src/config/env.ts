export type AppEnvironment = {
  databaseUrl: string
  testDatabaseUrl: string
  jwtAccessSecret: string
  studyTestClockSecret?: string
  port: number
  webPort: number
  nodeEnv: string
}

function required(name: string, value: string | undefined): string {
  if (!value) {
    throw new Error(`${name} is required`)
  }
  return value
}

function port(name: string, value: string | undefined, fallback: number): number {
  const parsed = Number(value ?? fallback)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) {
    throw new Error(`${name} must be a valid port number`)
  }
  return parsed
}

export function loadEnv(env: NodeJS.ProcessEnv = process.env): AppEnvironment {
  const jwtAccessSecret = required('JWT_ACCESS_SECRET', env.JWT_ACCESS_SECRET)
  if (jwtAccessSecret.length < 32) {
    throw new Error('JWT_ACCESS_SECRET must be at least 32 characters long')
  }
  const normalizedSecret = jwtAccessSecret.trim().toLowerCase()
  if (
    normalizedSecret === 'local-development-secret-change-before-production'
    || normalizedSecret === 'replace-this-with-a-secret-of-at-least-32-characters'
    || normalizedSecret.startsWith('generate_')
    || normalizedSecret.startsWith('replace-')
    || normalizedSecret.includes('placeholder')
  ) {
    throw new Error('JWT_ACCESS_SECRET must be a securely generated value')
  }

  const nodeEnv = env.NODE_ENV ?? 'development'
  let studyTestClockSecret: string | undefined
  if (nodeEnv === 'test') {
    studyTestClockSecret = env.STUDY_TEST_CLOCK_SECRET
    if (!studyTestClockSecret || studyTestClockSecret.length < 32) {
      throw new Error('STUDY_TEST_CLOCK_SECRET must be at least 32 characters long')
    }
    if (studyTestClockSecret === jwtAccessSecret) {
      throw new Error('STUDY_TEST_CLOCK_SECRET must differ from JWT_ACCESS_SECRET')
    }
  }

  return {
    databaseUrl: required('DATABASE_URL', env.DATABASE_URL),
    testDatabaseUrl: required('TEST_DATABASE_URL', env.TEST_DATABASE_URL),
    jwtAccessSecret,
    ...(studyTestClockSecret ? { studyTestClockSecret } : {}),
    port: port('PORT', env.PORT, 3000),
    webPort: port('WEB_PORT', env.WEB_PORT, 8080),
    nodeEnv,
  }
}
