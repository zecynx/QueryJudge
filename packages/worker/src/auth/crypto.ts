import {
  argon2id,
  argon2Verify,
  setWASMModules,
} from "argon2-wasm-edge";
import argon2WASM from "argon2-wasm-edge/wasm/argon2.wasm";
import blake2bWASM from "argon2-wasm-edge/wasm/blake2b.wasm";

const ARGON2_TIME_COST = 3;
const ARGON2_MEMORY_COST = 65536;
const ARGON2_PARALLELISM = 1;
const ARGON2_HASH_LENGTH = 32;
const ARGON2_SALT_LENGTH = 16;

let wasmReady = false;
async function ensureWASM(): Promise<void> {
  if (wasmReady) return;
  await setWASMModules({ argon2WASM, blake2bWASM });
  wasmReady = true;
}

export async function hashPassword(password: string): Promise<string> {
  await ensureWASM();
  const salt = crypto.getRandomValues(new Uint8Array(ARGON2_SALT_LENGTH));
  return argon2id({
    password,
    salt,
    iterations: ARGON2_TIME_COST,
    memorySize: ARGON2_MEMORY_COST,
    parallelism: ARGON2_PARALLELISM,
    hashLength: ARGON2_HASH_LENGTH,
    outputType: "encoded",
  });
}

export async function verifyPassword(
  hash: string,
  password: string,
): Promise<boolean> {
  await ensureWASM();
  return argon2Verify({ hash, password });
}

export function generateToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
