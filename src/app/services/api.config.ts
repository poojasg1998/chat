import { Capacitor } from '@capacitor/core';
import { environment } from '../../environments/environment';

/**
 * Where the backend runs (see backend/server.js).
 * In the browser: the same computer the page came from (so it also works from another PC on the network).
 * In the Android/iOS app: the address set in environment.serverHost.
 */
const HOST = Capacitor.isNativePlatform() ? environment.serverHost : (location.hostname || 'localhost');

export const API_URL = `http://${HOST}:3001`;
export const SOCKET_URL = `http://${HOST}:3000`;

/** Turns a stored path such as /uploads/abc.png into a full URL. */
export function fileUrl(path?: string): string {
  if (!path) return '';
  return path.startsWith('http') ? path : `${API_URL}${path}`;
}
