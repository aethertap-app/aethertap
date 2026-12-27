import { type ClassValue, clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** `n` of a thing, with the noun's own plural: 1 sheet, 2 sheets. */
export const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`
