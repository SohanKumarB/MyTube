declare module "cookie" {
  export function parse(
    str: string,
    options?: Record<string, unknown>
  ): Record<string, string>;

  export function serialize(
    name: string,
    val: string,
    options?: {
      httpOnly?: boolean;
      path?: string;
      sameSite?: "lax" | "strict" | "none" | boolean;
      secure?: boolean;
      maxAge?: number;
      expires?: Date;
      domain?: string;
    }
  ): string;
}
