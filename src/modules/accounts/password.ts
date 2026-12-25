import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

// OWASP scrypt work factor N=2^15, r=8, p=3; asynchronous and bounded.
const options = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const prefix = "scrypt-v1";
function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, options, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derive(password, salt);
  return [prefix, salt.toString("hex"), hash.toString("hex")].join("$");
}

// Always derive once for unknown accounts to avoid a fast account-existence path.
const dummy = [prefix, "00".repeat(16), "00".repeat(64)].join("$");
export async function verifyPassword(
  password: string,
  stored = dummy,
): Promise<boolean> {
  const [version, salt, hash, ...extra] = stored.split("$");
  if (
    version !== prefix ||
    !/^[a-f0-9]{32}$/.test(salt ?? "") ||
    !/^[a-f0-9]{128}$/.test(hash ?? "") ||
    extra.length
  )
    return false;
  const actual = await derive(password, Buffer.from(salt, "hex"));
  return timingSafeEqual(actual, Buffer.from(hash, "hex"));
}
