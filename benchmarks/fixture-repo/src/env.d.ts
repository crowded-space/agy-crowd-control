// Minimal ambient declarations so `bun x tsc --noEmit` works 100% offline
// in isolated temp benchmark workspaces without installing node_modules.
declare function structuredClone<T>(value: T): T;

declare module "node:crypto" {
  export interface Hash {
    update(data: string | Uint8Array): this;
    digest(encoding: "hex" | "base64"): string;
    digest(): Uint8Array & { readUInt32BE(offset?: number): number };
  }
  export interface Hmac {
    update(data: string | Uint8Array): this;
    digest(encoding: "hex" | "base64"): string;
    digest(): Uint8Array;
  }
  export function createHash(algorithm: string): Hash;
  export function createHmac(algorithm: string, key: string | Uint8Array): Hmac;
  export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean;
  export function randomBytes(size: number): Uint8Array & { toString(encoding?: string): string };
}

declare class Buffer extends Uint8Array {
  static from(input: string, encoding?: string): Buffer;
  static from(input: Uint8Array | ArrayBuffer | number[]): Buffer;
  static byteLength(input: string, encoding?: string): number;
  readUInt32BE(offset?: number): number;
  toString(encoding?: string): string;
}

declare module "bun:test" {
  export function describe(name: string, fn: () => void): void;
  export function test(name: string, fn: () => void | Promise<void>): void;
  export function it(name: string, fn: () => void | Promise<void>): void;
  export function beforeEach(fn: () => void | Promise<void>): void;
  export function afterEach(fn: () => void | Promise<void>): void;
  export function expect(actual: unknown): any;
}
