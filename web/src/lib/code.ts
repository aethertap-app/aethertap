import { REGEXP_ONLY_DIGITS } from 'input-otp'

/** The code the sign in form asks for. The pattern is the digits-only one the input-otp package
 * exports, so a value typed one digit at a time passes while it is still short. */
export const codePattern = REGEXP_ONLY_DIGITS

/** Cleans a code copied from somewhere else down to its digits, so "123 456" or "123-456" still
 * fills the six boxes. */
export function cleanCode(value: string) {
  return value.replace(/\D/g, '')
}
