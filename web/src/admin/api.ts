import type { EventInput, EventItem, SettingsInput, SettingsView, Ticket, TicketInput } from '../../../api/src/types';
import { getConfig } from '../shared/config';
import { HttpError, request } from '../shared/http';
import { getAccessToken } from '../shared/wsso-client';

export class AuthError extends Error {}

async function call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const token = getConfig().mock ? 'mock' : await getAccessToken();
  if (!token) throw new AuthError('ログインが必要です');
  try {
    return await request<T>(path, { method, body, headers: { Authorization: `Bearer ${token}` } });
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) throw new AuthError('ログインの有効期限が切れました');
    throw e;
  }
}

const enc = encodeURIComponent;

export const api = {
  events: () => call<EventItem[]>('/events'),
  createEvent: (e: EventInput) => call<EventItem>('/events', 'POST', e),
  saveEvent: (id: string, e: EventInput) => call<EventItem>(`/events/${enc(id)}`, 'PUT', e),
  tickets: (eventId: string) => call<Ticket[]>(`/events/${enc(eventId)}/tickets`),
  issue: (eventId: string, t: TicketInput) => call<Ticket>(`/events/${enc(eventId)}/tickets`, 'POST', t),
  email: (id: string) => call<Ticket>(`/tickets/${enc(id)}/email`, 'POST', {}),
  setStatus: (id: string, status: 'used' | 'unused') => call<Ticket>(`/tickets/${enc(id)}/status`, 'POST', { status }),
  settings: () => call<SettingsView>('/settings'),
  saveSettings: (s: SettingsInput) => call<SettingsView>('/settings', 'PUT', s),
};
