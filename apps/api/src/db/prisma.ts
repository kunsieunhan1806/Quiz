import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../generated/prisma/client.js'
import { assertSafeTestDatabaseUrl } from './test-database-safety.js'

const connectionString = process.env.NODE_ENV === 'test'
  ? process.env.TEST_DATABASE_URL
  : process.env.DATABASE_URL

if (!connectionString) {
  throw new Error(
    process.env.NODE_ENV === 'test'
      ? 'TEST_DATABASE_URL is required for integration tests'
      : 'DATABASE_URL is required',
  )
}

if (process.env.NODE_ENV === 'test') {
  assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, process.env.DATABASE_URL)
}

export const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString }),
})
