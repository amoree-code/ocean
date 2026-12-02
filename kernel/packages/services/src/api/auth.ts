import { timingSafeEqual } from "node:crypto";

// Token checks for the local API (T-344, 3d). The same credential format the webhook gateway
// uses: `token`, `id=token`, or `id@read|act=token`, comma separated. A token with no scopes
// may do anything; a scoped one only what it names (a wrong scope is 403, not 401).

export type Scope = "read" | "act";

type Credential = {
  id: string;
  token: string;
  scopes: Set<string> | undefined;
};

export function sameSecret(expected: string, actual: string | undefined) {
  if (actual === undefined) return false;
  const expectedBytes = Buffer.from(expected);
  const actualBytes = Buffer.from(actual);
  return (
    expectedBytes.length === actualBytes.length &&
    timingSafeEqual(expectedBytes, actualBytes)
  );
}

export function parseCredentials(spec: string): Credential[] {
  return spec
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const separator = entry.indexOf("=");
      if (separator < 1)
        return { id: "default", token: entry, scopes: undefined };
      const label = entry.slice(0, separator);
      const at = label.indexOf("@");
      return {
        id: at < 1 ? label : label.slice(0, at),
        token: entry.slice(separator + 1),
        scopes:
          at < 1
            ? undefined
            : new Set(
                label
                  .slice(at + 1)
                  .split("|")
                  .filter(Boolean),
              ),
      };
    })
    .filter((credential) => credential.token.length > 0);
}

export type AuthResult =
  | { ok: true; id: string }
  | { ok: false; status: 401 | 403 };

// `scope` undefined means "any valid token" (a route that does not exist still needs a login
// before it says 404, so the route list does not leak).
export function authorize(
  credentials: Credential[],
  token: string | undefined,
  scope: Scope | undefined,
): AuthResult {
  const matched = credentials.filter((credential) =>
    sameSecret(credential.token, token),
  );
  if (!matched.length) return { ok: false, status: 401 };
  const allowed = matched.find(
    (credential) =>
      scope === undefined || !credential.scopes || credential.scopes.has(scope),
  );
  return allowed ? { ok: true, id: allowed.id } : { ok: false, status: 403 };
}
