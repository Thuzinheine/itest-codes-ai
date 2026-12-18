import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createSign, generateKeyPairSync } from "node:crypto";
import { AuthTokenError, clearFirebaseKeyCache, verifyFirebaseIdToken } from "../lib/firebase-verify.ts";

const PROJECT_ID = "test-project";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const publicJwk = { ...publicKey.export({ format: "jwk" }), kid: "test-key-1", alg: "RS256", use: "sig" };

function base64url(value: Buffer | string): string {
  return Buffer.from(value).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function makeToken(
  overrides: Record<string, unknown> = {},
  header: Record<string, unknown> = { alg: "RS256", kid: "test-key-1", typ: "JWT" }
): string {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const payload = {
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    sub: "uid-123",
    user_id: "uid-123",
    email: "player@example.com",
    email_verified: true,
    iat: nowSeconds - 30,
    auth_time: nowSeconds - 30,
    exp: nowSeconds + 3600,
    ...overrides,
  };
  const body = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`;
  const signer = createSign("RSA-SHA256");
  signer.update(body);
  signer.end();
  return `${body}.${base64url(signer.sign(privateKey))}`;
}

/** Stands in for Google's JWKS endpoint. */
function fakeFetch(): typeof fetch {
  return (async () =>
    new Response(JSON.stringify({ keys: [publicJwk] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })) as unknown as typeof fetch;
}

function verify(token: string, now = () => Date.now()) {
  return verifyFirebaseIdToken(token, {
    projectId: PROJECT_ID,
    fetchImpl: fakeFetch(),
    now,
  });
}

describe("verifyFirebaseIdToken", () => {
  it("accepts a correctly signed token for this project", async () => {
    clearFirebaseKeyCache();
    const user = await verify(makeToken());
    assert.equal(user.uid, "uid-123");
    assert.equal(user.email, "player@example.com");
    assert.equal(user.emailVerified, true);
  });

  it("rejects a missing or malformed token", async () => {
    await assert.rejects(() => verify(""), AuthTokenError);
    await assert.rejects(() => verify("not-a-jwt"), /malformed/i);
  });

  it("rejects the alg=none bypass", async () => {
    const header = base64url(JSON.stringify({ alg: "none", kid: "test-key-1" }));
    const payload = base64url(JSON.stringify({ sub: "uid-123", aud: PROJECT_ID }));
    await assert.rejects(() => verify(`${header}.${payload}.`), /unsupported algorithm/i);
  });

  it("rejects a token signed by another key", async () => {
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const body = makeToken().split(".");
    const signer = createSign("RSA-SHA256");
    signer.update(`${body[0]}.${body[1]}`);
    signer.end();
    const forged = `${body[0]}.${body[1]}.${base64url(signer.sign(other.privateKey))}`;
    await assert.rejects(() => verify(forged), /signature/i);
  });

  it("rejects an expired token and one issued in the future", async () => {
    const now = Math.floor(Date.now() / 1000);
    await assert.rejects(() => verify(makeToken({ exp: now - 120 })), /expired/i);
    await assert.rejects(() => verify(makeToken({ iat: now + 600, auth_time: now + 600 })), /not valid yet/i);
  });

  it("rejects a token minted for a different project", async () => {
    await assert.rejects(
      () =>
        verify(
          makeToken({
            aud: "someone-else",
            iss: "https://securetoken.google.com/someone-else",
          })
        ),
      /another project/i
    );
  });

  it("rejects a tampered payload", async () => {
    const [header, , signature] = makeToken().split(".");
    const tampered = base64url(
      JSON.stringify({
        aud: PROJECT_ID,
        iss: `https://securetoken.google.com/${PROJECT_ID}`,
        sub: "attacker",
        iat: Math.floor(Date.now() / 1000) - 10,
        auth_time: Math.floor(Date.now() / 1000) - 10,
        exp: Math.floor(Date.now() / 1000) + 3600,
      })
    );
    await assert.rejects(() => verify(`${header}.${tampered}.${signature}`), /signature|not recognised/i);
  });
});
