import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'

import { api, errorText, queryClient, type Settings } from '@/lib/api'

export const SETTINGS = ['settings'] as const

export function useSettings() {
  return useQuery({ queryKey: SETTINGS, queryFn: () => api<Settings>('/api/settings') })
}

type Changes = Partial<Settings['values']>

/** A change applies at once and is saved to the server behind it; the server's answer is the
 * truth once it arrives. */
export function useSaveSettings() {
  return useMutation({
    mutationFn: (changes: Changes) => api<Settings>('/api/settings', { method: 'PUT', body: changes }),
    onMutate: (changes) => {
      const before = queryClient.getQueryData<Settings>(SETTINGS)
      if (before) {
        queryClient.setQueryData(SETTINGS, { ...before, values: { ...before.values, ...changes } })
      }
      return { before }
    },
    onError: (error, _changes, context) => {
      if (context?.before) queryClient.setQueryData(SETTINGS, context.before)
      toast.error(errorText(error))
    },
    onSuccess: (settings) => queryClient.setQueryData(SETTINGS, settings),
  })
}
