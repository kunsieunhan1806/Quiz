import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../generated/prisma/client.js'

const connectionString = process.env.NODE_ENV === 'test'
  ? (process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5433/hanzi_test')
  : process.env.DATABASE_URL

if (!connectionString) {
  throw new Error('DATABASE_URL is required')
}

export const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString }),
})
