import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  computeAliasGuardHash,
  computeEmailHash,
  generateReadableCode,
  normalizeCustomerEmail,
  ReferralInputError,
} from "../../domain/referrals.ts";
import { readAdminConfig } from "../admin/config.ts";

export const MEMBER_SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

export type MemberRole = "member" | "admin";

export interface VerifiedMemberFirebaseIdentity {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayFirstName: string | null;
}

export interface MemberSession {
  customerId: string;
  firebaseUid: string;
  email: string;
  displayFirstName: string | null;
  referralCode: string;
  role: MemberRole;
  csrfToken: string;
}

export interface MemberLoginResult {
  member: MemberSession;
  cookieHeader: string;
  signupBonusAwarded: number;
  pointsBalance: number;
}

export class MemberAuthError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "MemberAuthError";
    this.status = status;
    this.code = code;
  }
}

export function memberCookieName(siteOrigin: string): string {
  const secure = new URL(siteOrigin).protocol === "https:";
  return `${secure ? "__Host-" : "dev-"}hive-member`;
}

function hashSessionToken(token: string): string {
  return createHash("sha256")
    .update(`true-hive:member-session:v1:${token}`)
    .digest("hex");
}

export function deriveMemberCsrfToken(sessionToken: string): string {
  return createHmac("sha256", sessionToken)
    .update("true-hive:member-csrf:v1")
    .digest("base64url");
}

function serializeMemberCookie(
  siteOrigin: string,
  value: string,
  maxAge: number,
): string {
  const secure = new URL(siteOrigin).protocol === "https:";
  return `${memberCookieName(siteOrigin)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

function sanitizeFirstName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw
    .trim()
    .replace(/[\x00-\x1f\x7f\u2028\u2029]/g, "")
    .split(/\s+/)[0];
  if (!trimmed) return null;
  return trimmed.slice(0, 60);
}

/** The member session token carried by the cookie, only when it has the issued format (session lookup is separate). */
export function readRawMemberToken(
  request: Request,
  siteOrigin: string,
): string | null {
  const header = request.headers.get("Cookie") ?? "";
  if (header.length > 16384) return null;
  const name = memberCookieName(siteOrigin);
  const matches = header
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`));
  if (matches.length !== 1) return null;
  const value = matches[0]!.slice(name.length + 1);
  if (!/^[A-Za-z0-9_-]{43}$/.test(value)) return null;
  return value;
}

export function assertSameOriginPost(
  request: Request,
  siteOrigin: string,
): void {
  const originUrl = new URL(siteOrigin);
  if (request.method !== "POST") {
    throw new MemberAuthError(405, "INVALID_METHOD", "Use a POST request.");
  }
  const reqOrigin = request.headers.get("Origin");
  const reqHost = request.headers.get("Host");
  const secFetch = request.headers.get("Sec-Fetch-Site");
  if (
    new URL(request.url).origin !== originUrl.origin ||
    (reqHost && reqHost.toLowerCase() !== originUrl.host) ||
    reqOrigin !== originUrl.origin ||
    (secFetch && secFetch !== "same-origin")
  ) {
    throw new MemberAuthError(
      403,
      "INVALID_ORIGIN",
      "Use the configured storefront origin.",
    );
  }
}

export function getMemberFirebaseWebConfig(): {
  enabled: boolean;
  apiKey: string | null;
  authDomain: string | null;
  projectId: string | null;
} {
  try {
    const config = readAdminConfig();
    if (!config.enabled || !config.apiKey || !config.projectId) {
      return {
        enabled: false,
        apiKey: null,
        authDomain: null,
        projectId: null,
      };
    }
    return {
      enabled: true,
      apiKey: config.apiKey,
      authDomain: `${config.projectId}.firebaseapp.com`,
      projectId: config.projectId,
    };
  } catch {
    return { enabled: false, apiKey: null, authDomain: null, projectId: null };
  }
}

export async function verifyMemberFirebaseIdToken(
  idToken: string,
  displayNameOverride?: string | null,
): Promise<VerifiedMemberFirebaseIdentity> {
  if (
    typeof idToken !== "string" ||
    idToken.length < 16 ||
    idToken.length > 16384
  ) {
    throw new MemberAuthError(
      400,
      "INVALID_TOKEN",
      "A valid Firebase ID token is required.",
    );
  }
  const config = readAdminConfig();
  if (!config.enabled || !config.projectId || !config.serviceAccount) {
    throw new MemberAuthError(
      503,
      "AUTH_UNAVAILABLE",
      "Customer account sign-in is not configured on this server.",
    );
  }
  let decoded: {
    uid?: string;
    aud?: string;
    iss?: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
  };
  try {
    const { getAdminFirebase } = await import("./firebase.ts");
    const firebase = getAdminFirebase(config);
    decoded = (await firebase.verifyIdToken(idToken, true)) as typeof decoded;
  } catch {
    throw new MemberAuthError(
      401,
      "INVALID_TOKEN",
      "Your sign-in session could not be verified. Please try signing in again.",
    );
  }

  if (
    !decoded.uid ||
    decoded.uid.length > 128 ||
    decoded.aud !== config.projectId ||
    decoded.iss !== `https://securetoken.google.com/${config.projectId}`
  ) {
    throw new MemberAuthError(
      401,
      "INVALID_TOKEN",
      "Your sign-in session could not be verified.",
    );
  }

  if (decoded.email_verified !== true) {
    throw new MemberAuthError(
      403,
      "EMAIL_NOT_VERIFIED",
      "Please verify your email address using the link we sent before signing in to Hive Rewards.",
    );
  }

  let email: string;
  try {
    email = normalizeCustomerEmail(decoded.email ?? "");
  } catch (error) {
    if (error instanceof ReferralInputError) {
      throw new MemberAuthError(
        400,
        "INVALID_EMAIL",
        "A valid email address is required on your account.",
      );
    }
    throw error;
  }

  return {
    uid: decoded.uid,
    email,
    emailVerified: true,
    displayFirstName:
      sanitizeFirstName(displayNameOverride) ?? sanitizeFirstName(decoded.name),
  };
}

async function runTx<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function loginMemberWithFirebaseIdentity(
  pool: Pool,
  identity: VerifiedMemberFirebaseIdentity,
  options: {
    siteOrigin: string;
    now?: number;
    randomBytesFn?: (size: number) => Uint8Array;
  },
): Promise<MemberLoginResult> {
  if (!identity.emailVerified) {
    throw new MemberAuthError(
      403,
      "EMAIL_NOT_VERIFIED",
      "Verify your email address before signing in.",
    );
  }
  const normalizedEmail = normalizeCustomerEmail(identity.email);
  const emailHash = computeEmailHash(normalizedEmail);
  const aliasGuardHash = computeAliasGuardHash(normalizedEmail);
  const now = options.now ?? Date.now();
  const rng = options.randomBytesFn ?? randomBytes;

  return runTx(pool, async (client) => {
    // Serialize signup bonus & account linking per alias guard so concurrent signups cannot double-award.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
      [`member-signup:${aliasGuardHash}`],
    );

    const existing = (
      await client.query<{
        customer_id: string;
        email_normalized: string;
        firebase_uid: string | null;
        display_first_name: string | null;
        referral_code: string;
        points_balance: number;
      }>(
        `SELECT customer_id, email_normalized, firebase_uid, display_first_name,
                referral_code, points_balance
         FROM customer_accounts
         WHERE firebase_uid = $1 OR email_hash = $2
         ORDER BY (firebase_uid = $1) DESC
         LIMIT 1
         FOR UPDATE`,
        [identity.uid, emailHash],
      )
    ).rows[0];

    let customerId: string;
    let referralCode: string;
    let pointsBalance: number;
    let displayFirstName: string | null;

    if (existing) {
      if (existing.firebase_uid && existing.firebase_uid !== identity.uid) {
        throw new MemberAuthError(
          409,
          "ACCOUNT_CONFLICT",
          "This email address is already linked to another sign-in method. Please sign in with your original method or contact the shop.",
        );
      }
      customerId = existing.customer_id;
      referralCode = existing.referral_code;
      pointsBalance = Number(existing.points_balance);
      displayFirstName =
        existing.display_first_name ?? identity.displayFirstName ?? null;
      if (
        existing.firebase_uid !== identity.uid ||
        (!existing.display_first_name && displayFirstName)
      ) {
        await client.query(
          `UPDATE customer_accounts
           SET firebase_uid = $2,
               display_first_name = COALESCE(display_first_name, $3),
               revision = revision + 1,
               updated_at = CURRENT_TIMESTAMP
           WHERE customer_id = $1`,
          [customerId, identity.uid, displayFirstName],
        );
      }
    } else {
      let inserted: {
        customer_id: string;
        referral_code: string;
        points_balance: number;
      } | null = null;
      for (let attempt = 0; attempt < 8; attempt++) {
        const candidateCode = generateReadableCode("HIVE", rng);
        const newId = randomUUID();
        const res = await client.query<{
          customer_id: string;
          referral_code: string;
          points_balance: number;
        }>(
          `INSERT INTO customer_accounts (
             customer_id, email_normalized, email_hash, alias_guard_hash,
             display_first_name, firebase_uid, referral_code, points_balance
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, 0)
           ON CONFLICT (referral_code) DO NOTHING
           RETURNING customer_id, referral_code, points_balance`,
          [
            newId,
            normalizedEmail,
            emailHash,
            aliasGuardHash,
            identity.displayFirstName,
            identity.uid,
            candidateCode,
          ],
        );
        if (res.rows[0]) {
          inserted = res.rows[0];
          break;
        }
      }
      if (!inserted) {
        throw new MemberAuthError(
          503,
          "ACCOUNT_CREATE_FAILED",
          "Could not initialize your Hive Rewards account. Please try again.",
        );
      }
      customerId = inserted.customer_id;
      referralCode = inserted.referral_code;
      pointsBalance = Number(inserted.points_balance);
      displayFirstName = identity.displayFirstName;
    }

    // Award one-time +50 Hive Points welcome bonus when loyalty is enabled and alias has never received one.
    let signupBonusAwarded = 0;
    const settingsRow = (
      await client.query<{
        loyalty_enabled: boolean;
        signup_bonus_points: number;
      }>(
        `SELECT loyalty_enabled, signup_bonus_points
         FROM growth_settings
         WHERE id = 1`,
      )
    ).rows[0];

    const bonusPts =
      settingsRow?.loyalty_enabled && settingsRow.signup_bonus_points > 0
        ? Number(settingsRow.signup_bonus_points)
        : 0;

    if (bonusPts > 0) {
      const priorAliasBonus = await client.query(
        `SELECT 1
         FROM loyalty_ledger l
         JOIN customer_accounts c ON c.customer_id = l.customer_id
         WHERE c.alias_guard_hash = $1
           AND l.entry_type = 'welcome_bonus'
         LIMIT 1`,
        [aliasGuardHash],
      );
      if (!priorAliasBonus.rowCount) {
        const updated = (
          await client.query<{ points_balance: number }>(
            `UPDATE customer_accounts
             SET points_balance = points_balance + $2,
                 revision = revision + 1,
                 updated_at = CURRENT_TIMESTAMP
             WHERE customer_id = $1
             RETURNING points_balance`,
            [customerId, bonusPts],
          )
        ).rows[0]!;
        pointsBalance = Number(updated.points_balance);
        await client.query(
          `INSERT INTO loyalty_ledger (
             entry_id, customer_id, points_delta, balance_after,
             entry_type, operation_id, reason
           ) VALUES ($1, $2, $3, $4, 'welcome_bonus', $5, $6)`,
          [
            randomUUID(),
            customerId,
            bonusPts,
            pointsBalance,
            randomUUID(),
            `Account signup welcome bonus (+${bonusPts} Hive Points)`,
          ],
        );
        signupBonusAwarded = bonusPts;
      }
    }

    // Check read-only whether this Firebase UID is an authorized store admin (Cody/Logan).
    // Note: This NEVER grants admin session privileges; /inventory/* always requires separate MFA login.
    const adminRow = (
      await client.query<{ active: boolean }>(
        `SELECT active FROM admin_memberships WHERE uid = $1`,
        [identity.uid],
      )
    ).rows[0];
    const role: MemberRole = adminRow?.active ? "admin" : "member";

    const sessionToken = Buffer.from(rng(32)).toString("base64url");
    const sessionHash = hashSessionToken(sessionToken);
    const expiresAt = new Date(now + MEMBER_SESSION_MAX_AGE_SECONDS * 1000);
    await client.query(
      `INSERT INTO customer_sessions (session_hash, customer_id, firebase_uid, expires_at)
       VALUES ($1, $2, $3, $4)`,
      [sessionHash, customerId, identity.uid, expiresAt],
    );

    const member: MemberSession = {
      customerId,
      firebaseUid: identity.uid,
      email: normalizedEmail,
      displayFirstName,
      referralCode,
      role,
      csrfToken: deriveMemberCsrfToken(sessionToken),
    };

    return {
      member,
      cookieHeader: serializeMemberCookie(
        options.siteOrigin,
        sessionToken,
        MEMBER_SESSION_MAX_AGE_SECONDS,
      ),
      signupBonusAwarded,
      pointsBalance,
    };
  });
}

export async function readMemberSession(
  pool: Pool,
  request: Request,
  siteOrigin: string,
  now = Date.now(),
): Promise<MemberSession | null> {
  const rawToken = readRawMemberToken(request, siteOrigin);
  if (!rawToken) return null;
  const sessionHash = hashSessionToken(rawToken);
  const row = (
    await pool.query<{
      customer_id: string;
      firebase_uid: string;
      email_normalized: string;
      display_first_name: string | null;
      referral_code: string;
      is_admin: boolean;
    }>(
      `SELECT cs.customer_id, cs.firebase_uid, ca.email_normalized,
              ca.display_first_name, ca.referral_code,
              COALESCE(am.active, false) AS is_admin
       FROM customer_sessions cs
       JOIN customer_accounts ca ON ca.customer_id = cs.customer_id
       LEFT JOIN admin_memberships am ON am.uid = cs.firebase_uid
       WHERE cs.session_hash = $1
         AND cs.revoked_at IS NULL
         AND cs.expires_at > $2`,
      [sessionHash, new Date(now)],
    )
  ).rows[0];
  if (!row) return null;
  return {
    customerId: row.customer_id,
    firebaseUid: row.firebase_uid,
    email: row.email_normalized,
    displayFirstName: row.display_first_name ?? null,
    referralCode: row.referral_code,
    role: row.is_admin ? "admin" : "member",
    csrfToken: deriveMemberCsrfToken(rawToken),
  };
}

export async function requireMemberMutation(
  pool: Pool,
  request: Request,
  siteOrigin: string,
): Promise<MemberSession> {
  assertSameOriginPost(request, siteOrigin);
  const member = await readMemberSession(pool, request, siteOrigin);
  if (!member) {
    throw new MemberAuthError(
      401,
      "MEMBER_AUTH_REQUIRED",
      "Please sign in to your Hive Rewards account first.",
    );
  }
  const token = request.headers.get("X-Member-CSRF") ?? "";
  if (
    !/^[A-Za-z0-9_-]{43}$/.test(token) ||
    !timingSafeEqual(Buffer.from(token), Buffer.from(member.csrfToken))
  ) {
    throw new MemberAuthError(
      403,
      "INVALID_MEMBER_CSRF",
      "Refresh the page and try again.",
    );
  }
  return member;
}

export async function logoutMemberSession(
  pool: Pool,
  request: Request,
  siteOrigin: string,
): Promise<{ cookieHeader: string }> {
  assertSameOriginPost(request, siteOrigin);
  const rawToken = readRawMemberToken(request, siteOrigin);
  if (rawToken) {
    const expectedCsrf = deriveMemberCsrfToken(rawToken);
    const providedCsrf = request.headers.get("X-Member-CSRF") ?? "";
    if (
      !/^[A-Za-z0-9_-]{43}$/.test(providedCsrf) ||
      !timingSafeEqual(Buffer.from(providedCsrf), Buffer.from(expectedCsrf))
    ) {
      throw new MemberAuthError(
        403,
        "INVALID_MEMBER_CSRF",
        "Refresh the page and try signing out again.",
      );
    }
    await pool.query(
      `UPDATE customer_sessions
       SET revoked_at = CURRENT_TIMESTAMP
       WHERE session_hash = $1 AND revoked_at IS NULL`,
      [hashSessionToken(rawToken)],
    );
  }
  return { cookieHeader: serializeMemberCookie(siteOrigin, "", 0) };
}
