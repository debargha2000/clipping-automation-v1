export function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Token for mutating API calls when the server enforces CLIPSMITH_TOKEN.
 * Checks HTML-injected runtime token first, then build/dev env token.
 */
export function clipSmithToken(): string | undefined {
  const injected = (window as unknown as { __CLIPSMITH_TOKEN__?: string }).__CLIPSMITH_TOKEN__;
  if (injected) return injected;
  const fromEnv = import.meta.env.VITE_CLIPSMITH_TOKEN as string | undefined;
  return fromEnv || undefined;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const token = clipSmithToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string>) || {}),
  };
  if (token) headers['X-ClipSmith-Token'] = token;

  const res = await fetch(path, { ...init, headers });
  if (!res.ok) {
    let msg = res.statusText;
    const text = await res.text();
    try {
      const parsed = JSON.parse(text);
      msg = parsed.error || text;
    } catch {
      if (text) msg = text;
    }
    throw new Error(msg);
  }
  return res.json();
}

export function uploadVideoFile(
  file: File,
  onProgress?: (pct: number) => void
): Promise<{ file_path: string; filename: string; size: number }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload');
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-Filename', encodeURIComponent(file.name));
    const token = clipSmithToken();
    if (token) xhr.setRequestHeader('X-ClipSmith-Token', token);

    xhr.upload.onprogress = e => {
      if (e.lengthComputable && onProgress) {
        onProgress(Math.round((e.loaded / e.total) * 100));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText));
        } catch {
          reject(new Error('Invalid upload response'));
        }
      } else {
        try {
          const parsed = JSON.parse(xhr.responseText);
          reject(new Error(parsed.error || xhr.statusText));
        } catch {
          reject(new Error(xhr.responseText || xhr.statusText));
        }
      }
    };
    xhr.onerror = () => reject(new Error('Network error while uploading file'));
    xhr.send(file);
  });
}
