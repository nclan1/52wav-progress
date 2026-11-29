import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";

const derive = promisify(scrypt);
const options = { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const format = /^scrypt\$131072\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/;

export function validPasswordHash(hash) {
  return typeof hash === "string" && format.test(hash);
}

export async function hashPassword(password) {
  if (password.length < 16 || password.length > 128)
    throw new Error("Choose a unique password with 16–128 characters.");
  const salt = randomBytes(16);
  const key = await derive(password, salt, 32, options);
  return `scrypt$131072$8$1$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

export async function verifyPassword(password, hash) {
  if (!validPasswordHash(hash)) return false;
  const [, , , , salt, expected] = hash.split("$");
  const key = await derive(
    password,
    Buffer.from(salt, "base64url"),
    32,
    options,
  );
  return timingSafeEqual(key, Buffer.from(expected, "base64url"));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (!process.stdin.isTTY)
    throw new Error("Run this in an interactive terminal.");
  // Do not echo the password or put it in arguments, shell history, or env files.
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const input = createInterface({
    input: process.stdin,
    output: silent,
    terminal: true,
  });
  try {
    process.stdout.write("Choose owner password (16–128 characters; hidden): ");
    const password = await input.question("");
    process.stdout.write("\nConfirm password (hidden): ");
    if (password !== (await input.question("")))
      throw new Error("Passwords did not match.");
    const hash = await hashPassword(password);
    process.stdout.write(
      `\n\nOWNER_PASSWORD_HASH (private hosting settings only):\n${hash}\n`,
    );
  } finally {
    input.close();
  }
}
