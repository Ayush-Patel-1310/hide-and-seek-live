// Usage: node scripts/hash-password.mjs "your admin password"
// Prints a PBKDF2 hash for the ADMIN_PASSWORD_HASH secret, plus a random SESSION_SECRET.
import { webcrypto as crypto } from "node:crypto";

const password = process.argv[2];
if (!password || password.length < 8) {
  console.error("Give a password of at least 8 characters.");
  process.exit(1);
}
const b64url = (b) => Buffer.from(b).toString("base64url");
const salt = crypto.getRandomValues(new Uint8Array(16));
const iterations = 100_000;
const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
console.log(`ADMIN_PASSWORD_HASH=pbkdf2_sha256$${iterations}$${b64url(salt)}$${b64url(new Uint8Array(bits))}`);
console.log(`SESSION_SECRET=${b64url(crypto.getRandomValues(new Uint8Array(32)))}`);
