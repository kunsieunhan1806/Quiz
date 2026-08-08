import { authConstraints } from '@hanzi/shared'
import { AuthApiError } from './auth.types'

type AuthField = 'email' | 'password' | 'displayName'
type FieldErrors = Partial<Record<AuthField, string>>

const messages: Record<AuthField, string> = {
  email: 'Email không hợp lệ.',
  password: `Mật khẩu cần có từ ${authConstraints.passwordMinLength} đến ${authConstraints.passwordMaxLength} ký tự.`,
  displayName: `Tên hiển thị cần có từ ${authConstraints.displayNameMinLength} đến ${authConstraints.displayNameMaxLength} ký tự.`,
}

function detailField(detail: unknown): string | null {
  if (!detail || typeof detail !== 'object') return null
  const record = detail as Record<string, unknown>
  const path = record.field ?? record.path ?? record.instancePath
  if (typeof path !== 'string') return null
  return path.replace(/^(?:[/.$]|\[)+/, '').split(/\.|\[/, 1)[0] || null
}

export function validationFeedback(error: unknown, supportedFields: AuthField[]): { fieldErrors: FieldErrors; summary: string } | null {
  if (!(error instanceof AuthApiError) || error.status !== 400) return null
  const fieldErrors: FieldErrors = {}
  if (Array.isArray(error.details)) {
    for (const detail of error.details) {
      const field = detailField(detail)
      if (field && supportedFields.includes(field as AuthField)) fieldErrors[field as AuthField] = messages[field as AuthField]
    }
  }
  return { fieldErrors, summary: Object.keys(fieldErrors).length ? '' : 'Vui lòng kiểm tra lại thông tin đã nhập.' }
}
