import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'

import { api, errorText, queryClient } from '@/lib/api'
import { PRINT_QUEUE } from '@/lib/print-queue'

/** A print somebody sent to the user. */
export interface ReceivedPrint {
  id: number
  name: string
  /** The sender's username; null once their account is gone. */
  from: string | null
  sent_at: number
  /** Not accepted or refused yet. */
  waiting: boolean
  sheets: number
  cards: number
  dpi: number
  preset: string | null
  queued: boolean
  exported_at: number | null
}

/** Another user a print can be sent to, and what they did with it last. */
export interface Recipient {
  id: number
  username: string
  state: 'waiting' | 'accepted' | 'refused' | null
}

/** Under the queue's key: whatever changes the queue changes which of these are in it. */
export const RECEIVED = [...PRINT_QUEUE, 'received'] as const
const recipientsKey = (printId: number) => ['recipients', printId] as const

/** Somebody else's doing changes this list, so it is asked again every minute. */
export function useReceivedPrints() {
  return useQuery({
    queryKey: RECEIVED,
    queryFn: () => api<ReceivedPrint[]>('/api/received-prints'),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  })
}

/** What can be done with a received print: the answer to it, then queueing it again or deleting it. */
export const RECEIVED_ACTIONS = {
  accept: { method: 'POST', path: (id: number) => `/api/received-prints/${id}/accept` },
  refuse: { method: 'POST', path: (id: number) => `/api/received-prints/${id}/refuse` },
  queue: { method: 'POST', path: (id: number) => `/api/print-queue/${id}` },
  remove: { method: 'DELETE', path: (id: number) => `/api/prints/${id}` },
} as const

export function useReceivedAction(action: keyof typeof RECEIVED_ACTIONS) {
  const { method, path } = RECEIVED_ACTIONS[action]
  return useMutation({
    mutationFn: (id: number) => api(path(id), { method }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: PRINT_QUEUE }),
    onError: (error) => toast.error(errorText(error)),
  })
}

export function useRecipients(printId: number, enabled: boolean) {
  return useQuery({
    queryKey: recipientsKey(printId),
    enabled,
    queryFn: () => api<Recipient[]>(`/api/prints/${printId}/recipients`),
  })
}

/** Sends the print as it is saved. */
export async function sendPrint(printId: number, userId: number) {
  const people = await api<Recipient[]>(`/api/prints/${printId}/send`, { method: 'POST', body: { user_id: userId } })
  queryClient.setQueryData(recipientsKey(printId), people)
}

/** Who sent a print, also when their account is gone. */
export const senderName = (from: string | null) => from ?? 'a deleted user'
