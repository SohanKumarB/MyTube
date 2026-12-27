import { COOKIE_NAME, ONE_YEAR_MS, OAUTH_STATE_COOKIE, decodeOAuthState } from "@shared/const";
import { parse as parseCookieHeader } from "cookie";
import type { AppDbHandle } from "../dbAdapter";
import * as db from "../dbCore";
import {
  formatClearCookieHeader,
  formatSetCookieHeader,
  getSessionCookieOptionsFromRequest,
} from "./cookies";
import { readRuntimeEnv, type RuntimeEnvSource } from "./env";
import { recordRegisteredSessionToken } from "./localAuth";
import { sdk } from "./sdk";

export async function handleOAuthCallbackFetch(
  request: Request,
  env?: RuntimeEnvSource,
  dbHandle?: AppDbHandle
): Promise<Response> {
  const url = new URL(request.url);
  const code = url.searchParams.get("code") ?? undefined;
  const state = url.searchParams.get("state") ?? undefined;

  if (!code || !state) {
    return Response.json({ error: "code and state are required" }, { status: 400 });
  }

  // CSRF guard: the nonce in `state` must match the one-time cookie planted
  // when starting login. An attacker can forge `state`, but not this cookie.
  const { nonce } = decodeOAuthState(state);
  const expectedNonce = parseCookieHeader(request.headers.get("cookie") ?? "")[OAUTH_STATE_COOKIE];
  if (!nonce || nonce !== expectedNonce) {
    return Response.json({ error: "invalid oauth state" }, { status: 403 });
  }

  const headers = new Headers();
  headers.append(
    "Set-Cookie",
    formatClearCookieHeader(OAUTH_STATE_COOKIE, {
      httpOnly: true,
      path: "/",
      sameSite: "none",
      secure: true,
    })
  );

  try {
    const tokenResponse = await sdk.exchangeCodeForToken(code, state, env);
    const userInfo = await sdk.getUserInfo(tokenResponse.accessToken, env);

    if (!userInfo.openId) {
      return Response.json({ error: "openId missing from user info" }, { status: 400, headers });
    }

    await db.upsertUser(
      {
        openId: userInfo.openId,
        name: userInfo.name || null,
        email: userInfo.email ?? null,
        loginMethod: userInfo.loginMethod ?? userInfo.platform ?? null,
        lastSignedIn: new Date(),
      },
      dbHandle
    );
    const persistedUser = await db.getUserByOpenId(userInfo.openId, dbHandle);
    if (!persistedUser) {
      return Response.json(
        { error: "Failed to persist authenticated user" },
        { status: 500, headers }
      );
    }

    const sessionToken = await sdk.createSessionToken(userInfo.openId, {
      name: userInfo.name || "",
      expiresInMs: ONE_YEAR_MS,
      envSource: env,
      jti: globalThis.crypto.randomUUID(),
    });
    await recordRegisteredSessionToken(
      persistedUser.id,
      sessionToken,
      new Date(Date.now() + ONE_YEAR_MS),
      dbHandle
    );

    const runtimeEnv = readRuntimeEnv(env);
    const cookieOptions = getSessionCookieOptionsFromRequest(request, runtimeEnv.isProduction);
    headers.append(
      "Set-Cookie",
      formatSetCookieHeader(COOKIE_NAME, sessionToken, {
        ...cookieOptions,
        maxAgeMs: ONE_YEAR_MS,
      })
    );
    headers.set("Location", new URL("/", url).toString());

    return new Response(null, {
      status: 302,
      headers,
    });
  } catch (error) {
    console.error(
      "[OAuth] Callback failed",
      error instanceof Error ? error.message : "unknown error"
    );
    return Response.json({ error: "OAuth callback failed" }, { status: 500, headers });
  }
}
