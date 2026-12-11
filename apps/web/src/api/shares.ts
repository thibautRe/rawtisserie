/** Sharing between accounts (roadmap 8.18): one's shares, those made for one, and opening one. */
import type {
  NewShare,
  NewShareLink,
  Share,
  ShareLinkCreated,
  ShareLinkPatch,
  ShareMember,
  SharePatch,
  SharedLibrary,
  SharedWithMe,
  VersionShare,
} from '@rawtisserie/api';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from './client.ts';

/** A share as its audience opens it, by its id (accounts) or a link's token. */
export function useSharedLibrary(key: string) {
  return useQuery({
    queryKey: ['shared', 'library', key],
    queryFn: () => api.get<SharedLibrary>(`/api/shared/${encodeURIComponent(key)}`),
    retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
    staleTime: 60_000,
  });
}

/** The address of a link to a share, for its token. */
export const shareLinkUrl = (token: string) => `${location.origin}/shared/${token}`;

/** The user's shares. */
export function useShares() {
  return useQuery({
    queryKey: ['shares'],
    queryFn: async () => (await api.get<{ shares: Share[] }>('/api/shares')).shares,
  });
}

/**
 * The user's shares that show a version now. Under `['shares']`, so whatever changes a
 * share refetches it.
 */
export function useVersionShares(id: string) {
  return useQuery({
    queryKey: ['shares', 'of', id],
    queryFn: async () => (await api.get<{ shares: VersionShare[] }>(`/api/versions/${id}/shares`)).shares,
  });
}

/** What other accounts shared with the user. */
export function useSharedWithMe() {
  return useQuery({
    queryKey: ['shared', 'with-me'],
    queryFn: async () => (await api.get<{ shares: SharedWithMe[] }>('/api/shared')).shares,
  });
}

function useShareMutation<V, R>(fn: (vars: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => qc.invalidateQueries({ queryKey: ['shares'] }) });
}

export const useCreateShare = () => useShareMutation((share: NewShare) => api.post<Share>('/api/shares', share));

export const useUpdateShare = () =>
  useShareMutation(({ id, patch }: { id: string; patch: SharePatch }) => api.patch<Share>(`/api/shares/${id}`, patch));

export const useDeleteShare = () => useShareMutation((id: string) => api.delete(`/api/shares/${id}`));

export const useAddShareMember = () =>
  useShareMutation(({ id, email }: { id: string; email: string }) =>
    api.post<ShareMember>(`/api/shares/${id}/members`, { email }),
  );

export const useCreateShareLink = () =>
  useShareMutation(({ id, link }: { id: string; link: NewShareLink }) =>
    api.post<ShareLinkCreated>(`/api/shares/${id}/links`, link),
  );

export const useRemoveShareMember = () =>
  useShareMutation(({ id, memberId }: { id: string; memberId: string }) =>
    api.delete(`/api/shares/${id}/members/${memberId}`),
  );

/** A link's name (null: none). */
export const useRenameShareLink = () =>
  useShareMutation(({ id, memberId, label }: { id: string; memberId: string; label: string | null }) =>
    api.patch<ShareMember>(`/api/shares/${id}/members/${memberId}`, { label } satisfies ShareLinkPatch),
  );

/** Leave a share made for the user. */
export function useLeaveShare() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/api/shared/${id}`),
    onSettled: () => qc.invalidateQueries({ queryKey: ['shared', 'with-me'] }),
  });
}
