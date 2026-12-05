// Temporary re-export until Task 4 moves the password call sites onto the
// PasswordHasher port. The implementation now lives in the Cloudflare adapter.
export { hashPassword, verifyPassword } from "../adapters/cloudflare/passwords";

export function generateToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
