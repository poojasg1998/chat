import { Capacitor } from '@capacitor/core';

/**
 * Saves a file the person asked to download.
 * Browser: a normal download. Android/iOS app: saved to Documents/SITE CRM, then the share sheet opens
 * so it can be opened (PDF viewer, Files) or sent on right away.
 * Returns where it was saved on the phone, or '' in the browser.
 */
export async function saveFile(blob: Blob, fileName: string): Promise<string> {
  const name = fileName.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'file';

  if (!Capacitor.isNativePlatform()) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return '';
  }

  const [{ Filesystem, Directory }, { Share }] = await Promise.all([import('@capacitor/filesystem'), import('@capacitor/share')]);
  const data = await toBase64(blob);
  let uri: string;
  let place = 'Documents/SITE CRM';
  try {
    uri = (await Filesystem.writeFile({ path: `SITE CRM/${name}`, data, directory: Directory.Documents, recursive: true })).uri;
  } catch {
    // Older phones may refuse the shared Documents folder: keep it in the app's own storage instead
    uri = (await Filesystem.writeFile({ path: name, data, directory: Directory.Data })).uri;
    place = 'the app';
  }
  try {
    await Share.share({ title: name, url: uri, dialogTitle: 'Open or share' });
  } catch { /* closing the share sheet is fine: the file is already saved */ }
  return place;
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}
