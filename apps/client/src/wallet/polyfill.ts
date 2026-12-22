import { Buffer } from "buffer";

// @solana/web3.js expects Node's Buffer. Imported before it.
(globalThis as { Buffer?: unknown }).Buffer ??= Buffer;
