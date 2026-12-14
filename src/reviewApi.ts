export class HttpError extends Error {
  status = 0;
}
export async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
  offset?: number,
  background = false,
  headers?: Record<string, string>,
): Promise<T> {
  const blob = body instanceof Blob;
  const checksum =
    blob && offset != null && crypto.subtle
      ? btoa(
          String.fromCharCode(
            ...new Uint8Array(
              await crypto.subtle.digest("SHA-256", await body.arrayBuffer()),
            ),
          ),
        )
      : undefined;
  const response = await fetch("/api/" + path, {
    method,
    // A tab can close or navigate immediately after Sign out. Let the
    // small, bodyless revocation reach the server across page teardown.
    // Never keep media or ordinary requests alive in the background.
    keepalive: path === "session" && method === "DELETE",
    headers: {
      ...headers,
      "X-Ownvero": "1",
      "Content-Type": blob ? "application/octet-stream" : "application/json",
      ...(background ? { Prefer: "respond-async" } : {}),
      ...(checksum ? { "Upload-Checksum": "sha256 " + checksum } : {}),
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
