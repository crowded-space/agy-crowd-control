declare function structuredClone<T>(value: T): T;

declare module "node:crypto" {
  export interface Hash {
    update(data: string | Uint8Array): this;
    digest(encoding: "hex" | "base64"): string;
    digest(): Uint8Array & { readUInt32BE(offset?: number): number };
  }
  export function createHash(algorithm: string): Hash;
}

declare module "bun:test" {
  export function describe(name: string, fn: () => void): void;
  export function test(name: string, fn: () => void | Promise<void>): void;
  export function it(name: string, fn: () => void | Promise<void>): void;
  export function expect(actual: unknown): any;
}
