import { reportFetch } from "./connection";
import { apiUrl } from "./platform";

/** The backend's error message (FastAPI `detail`), or the HTTP status. */
export async function errorDetail(res: Response): Promise<string> {
  const body = await res.json().catch(() => null);
  if (typeof body?.detail === "string") return body.detail;
  if (Array.isArray(body?.detail) && typeof body.detail[0]?.msg === "string") return body.detail[0].msg;
  return `HTTP ${res.status}`;
}

/** A failed request with its status, so callers can tell a 409 (name taken) from a dropped connection. */
export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request(url: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(apiUrl(url), init);
  } catch (err) {
    if ((err as Error)?.name !== "AbortError") reportFetch(false);
    throw err;
  }
  if (res.status < 500) reportFetch(true);
  if (!res.ok) throw new ApiError(await errorDetail(res), res.status);
  return res;
}

export async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  return (await request(url, { signal })).json();
}

export async function sendJson<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await request(url, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return res.status === 204 ? (undefined as T) : res.json();
}

export const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** A dropped connection (no HTTP answer), as opposed to the backend refusing the request. */
export const isNetworkError = (err: unknown) => !(err instanceof ApiError);

const MAX_EDGE = 2048;

/** Shrinks a photo to at most 2048px on its long edge as a JPEG (phone cameras make 8-12 MB files); other files pass through. */
export async function downscaleImage(file: File): Promise<File> {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type)) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.type === "image/jpeg") {
      bitmap.close();
      return file;
    }
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!blob) return file;
    return new File([blob], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch {
    return file;
  }
}

/** POST /api/notes/image with progress and abort. Resolves to the URL the image is served from. */
export function uploadImage(
  spaceId: number,
  file: File,
  opts: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
): Promise<{ url: string; name: string }> {
  const form = new FormData();
  form.append("space_id", String(spaceId));
  form.append("file", file);
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", apiUrl("/api/notes/image"));
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) opts.onProgress?.(event.loaded / event.total);
    };
    xhr.onload = () => {
      const res = new Response(xhr.responseText, { status: xhr.status });
      if (!res.ok) return void errorDetail(res).then((d) => reject(new ApiError(d, xhr.status)), reject);
      res.json().then((body: { url: string }) => resolve({ url: body.url, name: file.name }), reject);
    };
    xhr.onerror = () => reject(new Error("network error"));
    xhr.onabort = () => reject(new DOMException("Aborted", "AbortError"));
    opts.signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(form);
  });
}

/** GET /api/url-metadata: a web page's title, or null (the caller falls back to a plain link). */
export async function fetchUrlMetadata(url: string): Promise<string | null> {
  try {
    const meta = await getJson<{ title: string | null }>(`/api/url-metadata?url=${encodeURIComponent(url)}`);
    return meta.title?.replace(/\s+/g, " ").trim() || null;
  } catch {
    return null;
  }
}
