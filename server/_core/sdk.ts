import { AXIOS_TIMEOUT_MS, COOKIE_NAME, ONE_YEAR_MS, decodeOAuthState } from "@shared/const";
import { ForbiddenError } from "@shared/_core/errors";
import { parse as parseCookieHeader } from "cookie";
import { SignJWT, jwtVerify } from "jose";
import type { User } from "../../drizzle/schema";
import type { AppDbHandle } from "../dbAdapter";
import * as db from "../dbCore";

export type AuthRequestLike = {
  headers?: {
    cookie?: string;
    authorization?: string;
  };
  path?: string;
};
import { assertProductionJwtSecret, readRuntimeEnv, type RuntimeEnvSource } from "./env";
import {
  isCloudflareWorkerRuntime,
  LOCAL_SESSION_PREFIX,
  verifyLocalSession,
  verifyRegisteredJwtSession,
} from "./localAuth";
import type {
  ExchangeTokenRequest,
  ExchangeTokenResponse,
  GetUserInfoResponse,
  GetUserInfoWithJwtRequest,
  GetUserInfoWithJwtResponse,
} from "./types/manusTypes";

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

export type SessionPayload = {
  openId: string;
  appId: string;
  name: string;
};

const EXCHANGE_TOKEN_PATH = `/webdev.v1.WebDevAuthPublicService/ExchangeToken`;
const GET_USER_INFO_PATH = `/webdev.v1.WebDevAuthPublicService/GetUserInfo`;
const GET_USER_INFO_WITH_JWT_PATH = `/webdev.v1.WebDevAuthPublicService/GetUserInfoWithJwt`;

async function postJsonWithTimeout<TResponse>(
  baseUrl: string,
  path: string,
  body: unknown
): Promise<TResponse> {
  if (!baseUrl) {
    throw new Error("MANUS_OAUTH_API_URL is not configured.");
  }
  const targetUrl = `${baseUrl.replace(/\/+$/, "")}${path}`;
  const response = await fetch(targetUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(AXIOS_TIMEOUT_MS),
  });
  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(`OAuth RPC failed (${response.status}): ${errText.slice(0, 200)}`);
  }
  return (await response.json()) as TResponse;
}

class OAuthService {
  private decodeState(state: string): string {
    return decodeOAuthState(state).redirectUri;
  }

  async getTokenByCode(
    code: string,
    state: string,
    envSource?: RuntimeEnvSource
  ): Promise<ExchangeTokenResponse> {
    const env = readRuntimeEnv(envSource);
    const payload: ExchangeTokenRequest = {
      clientId: env.appId,
      grantType: "authorization_code",
      code,
      redirectUri: this.decodeState(state),
    };

    return postJsonWithTimeout<ExchangeTokenResponse>(
      env.oAuthServerUrl,
      EXCHANGE_TOKEN_PATH,
      payload
    );
  }

  async getUserInfoByToken(
    token: ExchangeTokenResponse,
    envSource?: RuntimeEnvSource
  ): Promise<GetUserInfoResponse> {
    const env = readRuntimeEnv(envSource);
    return postJsonWithTimeout<GetUserInfoResponse>(env.oAuthServerUrl, GET_USER_INFO_PATH, {
      accessToken: token.accessToken,
    });
  }
}

class SDKServer {
  private readonly oauthService = new OAuthService();

  private deriveLoginMethod(
    platforms: unknown,
    fallback: string | null | undefined
  ): string | null {
    if (fallback && fallback.length > 0) return fallback;
    if (!Array.isArray(platforms) || platforms.length === 0) return null;
    const set = new Set<string>(
      platforms.filter((p): p is string => typeof p === "string")
    );
    if (set.has("REGISTERED_PLATFORM_EMAIL")) return "email";
    if (set.has("REGISTERED_PLATFORM_GOOGLE")) return "google";
    if (set.has("REGISTERED_PLATFORM_APPLE")) return "apple";
    if (
      set.has("REGISTERED_PLATFORM_MICROSOFT") ||
      set.has("REGISTERED_PLATFORM_AZURE")
    )
      return "microsoft";
    if (set.has("REGISTERED_PLATFORM_GITHUB")) return "github";
    const first = Array.from(set)[0];
    return first ? first.toLowerCase() : null;
  }

  async exchangeCodeForToken(
    code: string,
    state: string,
    envSource?: RuntimeEnvSource
  ): Promise<ExchangeTokenResponse> {
    return this.oauthService.getTokenByCode(code, state, envSource);
  }

  async getUserInfo(
    accessToken: string,
    envSource?: RuntimeEnvSource
  ): Promise<GetUserInfoResponse> {
    const data = await this.oauthService.getUserInfoByToken(
      {
        accessToken,
      } as ExchangeTokenResponse,
      envSource
    );
    const rawData = data as unknown as Record<string, unknown>;
    const loginMethod = this.deriveLoginMethod(
      rawData.platforms,
      (rawData.platform as string | null | undefined) ?? data.platform ?? null
    );
    return {
      ...rawData,
      platform: loginMethod,
      loginMethod,
    } as GetUserInfoResponse;
  }

  private parseCookies(cookieHeader: string | undefined) {
    if (!cookieHeader) {
      return new Map<string, string>();
    }

    const parsed = parseCookieHeader(cookieHeader);
    return new Map(Object.entries(parsed));
  }

  private getSessionSecret(envSource?: RuntimeEnvSource) {
    const env = readRuntimeEnv(envSource);
    const secret = env.cookieSecret;
    if (!secret) throw new Error("JWT_SECRET / MANUS_JWT_SECRET is unavailable");
    const enforceProdSecret =
      env.isProduction ||
      (isCloudflareWorkerRuntime() &&
        env.nodeEnv !== "development" &&
        env.nodeEnv !== "test");
    assertProductionJwtSecret(secret, enforceProdSecret);
    return new TextEncoder().encode(secret);
  }

  async createSessionToken(
    openId: string,
    options: { expiresInMs?: number; name?: string; envSource?: RuntimeEnvSource; jti?: string } = {}
  ): Promise<string> {
    const env = readRuntimeEnv(options.envSource);
    return this.signSession(
      {
        openId,
        appId: env.appId,
        name: options.name || "",
      },
      options
    );
  }

  async signSession(
    payload: SessionPayload,
    options: { expiresInMs?: number; envSource?: RuntimeEnvSource; jti?: string } = {}
  ): Promise<string> {
    const issuedAt = Date.now();
    const expiresInMs = options.expiresInMs ?? ONE_YEAR_MS;
    const expirationSeconds = Math.floor((issuedAt + expiresInMs) / 1000);
    const secretKey = this.getSessionSecret(options.envSource);

    const signer = new SignJWT({
      openId: payload.openId,
      appId: payload.appId,
      name: payload.name,
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setExpirationTime(expirationSeconds);
    if (options.jti) {
      signer.setJti(options.jti);
    }
    return signer.sign(secretKey);
  }

  async verifySession(
    cookieValue: string | undefined | null,
    envSource?: RuntimeEnvSource
  ): Promise<{ openId: string; appId: string; name: string; jti?: string } | null> {
    if (!cookieValue) {
      return null;
    }

    try {
      const env = readRuntimeEnv(envSource);
      const secretKey = this.getSessionSecret(envSource);
      const { payload } = await jwtVerify(cookieValue, secretKey, {
        algorithms: ["HS256"],
      });
      const { openId, appId, name, jti } = payload as Record<string, unknown>;

      if (
        !isNonEmptyString(openId) ||
        !isNonEmptyString(appId) ||
        appId !== env.appId ||
        typeof name !== "string"
      ) {
        console.warn("[Auth] Session payload missing required fields");
        return null;
      }

      return {
        openId,
        appId,
        name,
        ...(typeof jti === "string" && jti.length > 0 ? { jti } : {}),
      };
    } catch (error) {
      console.warn("[Auth] Session verification failed", String(error));
      return null;
    }
  }

  async getUserInfoWithJwt(
    jwtToken: string,
    envSource?: RuntimeEnvSource
  ): Promise<GetUserInfoWithJwtResponse> {
    const env = readRuntimeEnv(envSource);
    const payload: GetUserInfoWithJwtRequest = {
      jwtToken,
      projectId: env.appId,
    };

    const data = await postJsonWithTimeout<GetUserInfoWithJwtResponse>(
      env.oAuthServerUrl,
      GET_USER_INFO_WITH_JWT_PATH,
      payload
    );

    const rawData = data as unknown as Record<string, unknown>;
    const loginMethod = this.deriveLoginMethod(
      rawData.platforms,
      (rawData.platform as string | null | undefined) ?? data.platform ?? null
    );
    return {
      ...rawData,
      platform: loginMethod,
      loginMethod,
    } as GetUserInfoWithJwtResponse;
  }

  extractSessionToken(req: AuthRequestLike): string | undefined {
    const cookies = this.parseCookies(req?.headers?.cookie);
    let sessionToken = cookies.get(COOKIE_NAME);
    if (!sessionToken && req?.path?.startsWith("/api/scheduled/")) {
      sessionToken = cookies.get("app_session_id");
    }
    if (!sessionToken) {
      const authHeader = req?.headers?.authorization;
      if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
        sessionToken = authHeader.slice(7);
      }
    }
    return sessionToken;
  }

  async authenticateRequest(
    req: AuthRequestLike,
    options?: { envSource?: RuntimeEnvSource; dbHandle?: AppDbHandle }
  ): Promise<AuthenticatedUser> {
    // 1. Prefer the session cookie (local or OAuth login).
    const cookies = this.parseCookies(req?.headers?.cookie);
    let sessionToken = cookies.get(COOKIE_NAME);
    if (!sessionToken && req?.path?.startsWith("/api/scheduled/")) {
      const ticket = cookies.get("app_session_id");
      const identity = await this.verifySession(ticket, options?.envSource);
      if (identity?.openId.startsWith(CRON_OPEN_ID_PREFIX)) sessionToken = ticket;
    }

    // 2. Fallback to the Authorization header (Preview auto-login or API clients).
    if (!sessionToken) {
      const authHeader = req?.headers?.authorization;
      if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
        sessionToken = authHeader.slice(7);
      }
    }

    // 3. Support SQLite/D1-backed local session tokens (mts_*).
    if (sessionToken?.startsWith(LOCAL_SESSION_PREFIX)) {
      const localUser = await verifyLocalSession(sessionToken, options?.dbHandle);
      if (!localUser) {
        throw ForbiddenError("Invalid or expired session");
      }
      return localUser;
    }

    const session = await this.verifySession(sessionToken, options?.envSource);

    if (!session) {
      throw ForbiddenError("Invalid session cookie");
    }

    if (session.jti && sessionToken) {
      const registeredUser = await verifyRegisteredJwtSession(sessionToken, options?.dbHandle);
      if (!registeredUser || registeredUser.openId !== session.openId) {
        throw ForbiddenError("OAuth session has been revoked or expired");
      }
      return registeredUser;
    }

    if (session.openId.startsWith(CRON_OPEN_ID_PREFIX)) {
      const userInfo = await this.getUserInfoWithJwt(
        sessionToken ?? "",
        options?.envSource
      );
      const taskUid = userInfo.taskUid ?? null;
      if (!taskUid) {
        throw ForbiddenError("Cron session missing task_uid");
      }
      return buildCronUser(userInfo);
    }

    const sessionUserId = session.openId;
    const signedInAt = new Date();
    let user = await db.getUserByOpenId(sessionUserId, options?.dbHandle);

    // If user not in DB, sync from OAuth server automatically
    if (!user) {
      try {
        const userInfo = await this.getUserInfoWithJwt(
          sessionToken ?? "",
          options?.envSource
        );
        await db.upsertUser(
          {
            openId: userInfo.openId,
            name: userInfo.name || null,
            email: userInfo.email ?? null,
            loginMethod: userInfo.loginMethod ?? userInfo.platform ?? null,
            lastSignedIn: signedInAt,
          },
          options?.dbHandle
        );
        user = await db.getUserByOpenId(userInfo.openId, options?.dbHandle);
      } catch (error) {
        console.error("[Auth] Failed to sync user from OAuth:", error);
        throw ForbiddenError("Failed to sync user info");
      }
    }

    if (!user) {
      throw ForbiddenError("User not found");
    }

    await db.upsertUser(
      {
        openId: user.openId,
        lastSignedIn: signedInAt,
      },
      options?.dbHandle
    );

    return user;
  }
}

const CRON_OPEN_ID_PREFIX = "cron_";

/** Result of `sdk.authenticateRequest`. Cron callbacks set `isCron=true` and `taskUid`; see `the Webdev skill references/scheduled-work.md`. */
export type AuthenticatedUser = User & {
  taskUid?: string;
  isCron?: boolean;
};

function buildCronUser(
  userInfo: GetUserInfoWithJwtResponse
): AuthenticatedUser {
  const now = new Date();
  return {
    id: -1,
    openId: userInfo.openId,
    name: userInfo.name || "Manus Scheduled Task",
    email: null,
    loginMethod: null,
    role: "user",
    createdAt: now,
    updatedAt: now,
    lastSignedIn: now,
    taskUid: userInfo.taskUid ?? undefined,
    isCron: true,
  } as AuthenticatedUser;
}

export const sdk = new SDKServer();
