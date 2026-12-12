export class HttpError extends Error {
  status = 0;
}
export async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
  offset?: number,
): Promise<T> {
  const blob = body instanceof Blob;
  const response = await fetch("/api/" + path, {
    method,
    headers: {
      "X-Ownvero": "1",
      "Content-Type": blob ? "application/octet-stream" : "application/json",
      ...(offset != null ? { "Upload-Offset": String(offset) } : {}),
    },
    body: blob ? body : JSON.stringify(body),
    signal,
    redirect: "error",
  });
  const result = await response.json();
  if (!response.ok) {
    const err = new HttpError(result.error || "Request failed");
    err.status = response.status;
    throw err;
  }
  return result;
}
export const href = (token: string) => location.origin + "/s/" + token;
