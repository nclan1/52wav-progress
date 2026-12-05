import express from "express";
import { Redis } from "@upstash/redis";
import { parseCookie } from "cookie";
import { metric } from "@vercel/functions";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { validPasswordHash, verifyPassword } from "./password.mjs";

const repository = "nclan1/52wav-progress";
const sessionSeconds = 8 * 60 * 60;
const loginWindowSeconds = 15 * 60;
const contents = `/repos/${repository}/contents/`;
const photoRoot = `https://raw.githubusercontent.com/${repository}/main/photos/`;
const date = z.iso.date().nullable();
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const entryID = z.number().int().min(1).max(52);
const log = z.strictObject({
  date,
  route: z.string().trim().max(300),
  miles: z.number().min(0).max(1000).nullable(),
  gainFt: z.number().int().min(0).max(100000).nullable(),
  viewRating: z.number().int().min(1).max(10).nullable().optional(),
  note: z.string().trim().max(10000),
  photo: z
    .strictObject({ url: z.string(), alt: z.string().trim().max(200) })
    .nullable(),
});
const edit = z.strictObject({
  sha,
  id: entryID,
  log,
  summits: z
    .array(z.strictObject({ done: z.boolean(), date }))
    .min(1)
    .max(2),
  nextUp: z
    .array(entryID)
    .max(52)
    .refine((ids) => new Set(ids).size === ids.length),
});
const photo = z.strictObject({
  sha,
  id: entryID,
  content: z
    .string()
    .max(1_398_104)
    .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
});

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

// Tests use the real routes with isolated storage and a simulated GitHub.
export function createApp({
  env = process.env,
  fetchImpl = fetch,
  redis,
} = {}) {
  const app = express();
  app.disable("x-powered-by");
  let origin;
  try {
    const url = new URL(env.PORTAL_ORIGIN);
    const local =
      env.NODE_ENV !== "production" &&
      ["localhost", "127.0.0.1"].includes(url.hostname) &&
      url.protocol === "http:";
    if (url.href !== `${url.origin}/` || (url.protocol !== "https:" && !local))
      throw new Error();
    origin = url.origin;
  } catch {
    origin = null;
  }
  const configured = Boolean(
    origin &&
      env.AUTH_SECRET?.length >= 32 &&
      validPasswordHash(env.OWNER_PASSWORD_HASH) &&
      env.GITHUB_TOKEN?.startsWith("github_pat_") &&
      env.KV_REST_API_URL?.startsWith("https://") &&
      env.KV_REST_API_TOKEN,
  );
  const secure = origin?.startsWith("https:") ?? true;
  const cookieName = `${secure ? "__Host-" : ""}52wav-session`;
  const cookieOptions = {
    httpOnly: true,
    sameSite: "strict",
    path: "/",
    secure,
  };
  const namespace = `52wav:${createHash("sha256")
    .update(origin ?? "")
    .digest("hex")}`;
  // Changing the password or secret invalidates sessions across every instance.
  const sessionVersion = configured
    ? createHmac("sha256", env.AUTH_SECRET)
        .update(env.OWNER_PASSWORD_HASH)
        .digest("hex")
    : "";
  if (configured)
    redis ??= new Redis({
      url: env.KV_REST_API_URL,
      token: env.KV_REST_API_TOKEN,
      retry: false,
      signal: () => AbortSignal.timeout(5000),
    });

  async function storage(action) {
    try {
      return await action();
    } catch {
      throw fail(
        503,
        "Secure sign-in storage is unavailable. Try again later.",
      );
    }
  }

  function sessionKey(request) {
    const token = parseCookie(request.headers.cookie ?? "")[cookieName];
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    return `${namespace}:session:${sessionVersion}:${createHash("sha256").update(token).digest("hex")}`;
  }

  async function authenticated(request) {
    const key = sessionKey(request);
    if (!key) return false;
    const expiresAt = await storage(() => redis.get(key));
    return typeof expiresAt === "number" && expiresAt > Date.now();
  }

  async function upstream(url, options = {}) {
    return fetchImpl(url, {
      ...options,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
  }

  async function github(path, token, options = {}) {
    let response;
    try {
      response = await upstream(`https://api.github.com${path}`, {
        ...options,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "52wav-owner-portal",
          ...(options.body ? { "Content-Type": "application/json" } : {}),
        },
      });
    } catch {
      throw fail(
        502,
        "GitHub could not be reached. The request was not retried.",
      );
    }
    if (!response.ok) {
      const status = [401, 403, 404, 409, 422, 429].includes(response.status)
        ? response.status === 401
          ? 403
          : response.status
        : 502;
      throw fail(status, "GitHub could not complete this request.");
    }
    return response.json();
  }

  app.use((_request, response, next) => {
    response.set({
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src blob: https://raw.githubusercontent.com; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'",
    });
    next();
  });

  app.use("/api", (request, response, next) => {
    const started = performance.now();
    const operation = request.path.startsWith("/auth/")
      ? "auth"
      : ["/session", "/log", "/photos"].includes(request.path)
        ? request.path.slice(1)
        : "unknown";
    response.on("finish", () => {
      const tags = {
        operation,
        outcome: response.statusCode < 400 ? "success" : "error",
      };
      metric("portal.requests", 1, tags);
      metric("portal.duration_ms", performance.now() - started, tags);
    });
    if (!configured)
      return next(
        fail(503, "Owner sign-in has not been configured on this host yet."),
      );
    if (request.get("host") !== new URL(origin).host)
      return next(fail(421, "Open the configured owner portal."));
    if (
      !["GET", "HEAD"].includes(request.method) &&
      request.get("origin") !== origin
    )
      return next(fail(403, "This request must come from the owner portal."));
    next();
  });

  app.use(
    "/api/auth",
    (request, _response, next) => {
      if (request.method !== "POST" || !request.is("application/json"))
        throw fail(415, "Send JSON from the owner portal.");
      next();
    },
    express.json({ limit: "2kb" }),
  );

  app.post("/api/auth/login", async (request, response) => {
    // This allowance is shared by ALL clients and instances, not spoofable IP headers.
    // MULTI + EXPIRE NX keeps the first attempt's expiry without extending lockouts.
    const [attempts] = await storage(() =>
      redis
        .multi()
        .incr(`${namespace}:login`)
        .expire(`${namespace}:login`, loginWindowSeconds, "NX")
        .exec(),
    );
    if (!Number.isSafeInteger(attempts) || attempts < 1)
      throw fail(
        503,
        "Secure sign-in storage is unavailable. Try again later.",
      );
    if (attempts > 10) {
      response.set("Retry-After", String(loginWindowSeconds));
      throw fail(
        429,
        "Too many sign-in attempts. Wait 15 minutes, then try again.",
      );
    }
    const parsed = z
      .strictObject({ password: z.string().min(1).max(128) })
      .safeParse(request.body);
    if (!parsed.success) throw fail(400, "Enter your owner password.");
    if (!(await verifyPassword(parsed.data.password, env.OWNER_PASSWORD_HASH)))
      throw fail(401, "Incorrect password.");
    const previous = sessionKey(request);
    if (previous) await storage(() => redis.del(previous));
    const token = randomBytes(32).toString("base64url");
    const key = `${namespace}:session:${sessionVersion}:${createHash("sha256").update(token).digest("hex")}`;
    await storage(() =>
      redis.set(key, Date.now() + sessionSeconds * 1000, {
        ex: sessionSeconds,
      }),
    );
    response.cookie(cookieName, token, {
      ...cookieOptions,
      maxAge: sessionSeconds * 1000,
    });
    response.json({ authenticated: true });
  });

  app.post("/api/auth/logout", async (request, response) => {
    const key = sessionKey(request);
    if (key) await storage(() => redis.del(key));
    response.clearCookie(cookieName, cookieOptions);
    response.json({ authenticated: false });
  });

  app.get("/api/session", async (request, response) => {
    response.json({ authenticated: await authenticated(request) });
  });

  app.use(["/api/log", "/api/photos"], async (request, _response, next) => {
    if (!(await authenticated(request)))
      throw fail(401, "Your session has expired. Sign in again.");
    request.githubToken = env.GITHUB_TOKEN;
    next();
  });

  async function readLog(token) {
    const file = await github(`${contents}data.json?ref=main`, token);
    const data = JSON.parse(
      Buffer.from(file.content, "base64").toString("utf8"),
    );
    if (data.edition !== 2025 || data.entries?.length !== 52)
      throw fail(
        422,
        "The log is not the expected 2025 list. Nothing was changed.",
      );
    return { sha: file.sha, data };
  }

  async function currentLog(token, expectedSHA) {
    const current = await readLog(token);
    if (current.sha !== expectedSHA)
      throw fail(409, "The log changed. Reload before saving.");
    return current;
  }

  app.get("/api/log", async (request, response) => {
    response.json(await readLog(request.githubToken));
  });

  app.use(
    ["/api/log", "/api/photos"],
    (request, _response, next) => {
      if (!request.is("application/json"))
        throw fail(415, "Send JSON from the owner portal.");
      next();
    },
    express.json({ limit: "1500kb" }),
  );

  app.put("/api/log", async (request, response) => {
    const parsed = edit.safeParse(request.body);
    if (!parsed.success)
      throw fail(
        400,
        "Some log fields are invalid. Check dates, lengths, and numbers.",
      );
    const change = parsed.data;
    const { data } = await currentLog(request.githubToken, change.sha);
    const entry = data.entries.find((item) => item.id === change.id);
    if (
      !entry ||
      change.summits.length !== entry.summits.length ||
      change.nextUp.some((id) => !data.entries.some((item) => item.id === id))
    )
      throw fail(400, "The peak or summit selection is invalid.");
    if (
      change.log.photo &&
      !new RegExp(
        `^${photoRoot.replaceAll(".", "\\.")}${entry.id}-[a-f0-9-]{36}\\.jpg$`,
      ).test(change.log.photo.url)
    )
      throw fail(400, "Choose a photo uploaded to this peak’s log.");
    entry.log = change.log;
    entry.summits.forEach((summit, index) =>
      Object.assign(summit, change.summits[index]),
    );
    data.nextUp = change.nextUp;
    delete data.seedNote;
    const saved = await github(`${contents}data.json`, request.githubToken, {
      method: "PUT",
      body: JSON.stringify({
        branch: "main",
        message: `Update hiking log: ${entry.name}`,
        sha: change.sha,
        content: Buffer.from(JSON.stringify(data, null, 2) + "\n").toString(
          "base64",
        ),
      }),
    });
    response.json({ sha: saved.content.sha, data });
  });

  app.post("/api/photos", async (request, response) => {
    const parsed = photo.safeParse(request.body);
    if (!parsed.success)
      throw fail(
        400,
        "Choose a JPEG photo no larger than 1 MB after resizing.",
      );
    const { id, sha: expectedSHA, content } = parsed.data;
    const bytes = Buffer.from(content, "base64");
    if (
      bytes.length > 1024 * 1024 ||
      bytes.length < 4 ||
      bytes.readUInt16BE(0) !== 0xffd8 ||
      bytes.readUInt16BE(bytes.length - 2) !== 0xffd9
    )
      throw fail(
        400,
        "Choose a JPEG photo no larger than 1 MB after resizing.",
      );
    const { data } = await currentLog(request.githubToken, expectedSHA);
    const entry = data.entries.find((item) => item.id === id);
    if (!entry) throw fail(400, "This peak is not on the list.");
    const filename = `${id}-${randomUUID()}.jpg`;
    await github(`${contents}photos/${filename}`, request.githubToken, {
      method: "PUT",
      body: JSON.stringify({
        branch: "main",
        message: `Add summit photo for ${entry.name}`,
        content,
      }),
    });
    response.json({ url: photoRoot + filename });
  });

  app.get("/", (_request, response) => response.redirect(302, "/admin/"));
  app.use(
    "/admin",
    express.static(fileURLToPath(new URL("./admin/", import.meta.url)), {
      dotfiles: "deny",
      etag: false,
      cacheControl: false,
    }),
  );
  app.use("/api", (_request, response) =>
    response.status(404).json({ message: "Not found." }),
  );
  app.use((error, _request, response, _next) => {
    const status =
      error.status >= 400 && error.status < 600 ? error.status : 500;
    response.status(status).json({
      message:
        error.type === "entity.parse.failed"
          ? "Send valid JSON from the owner portal."
          : status === 413
            ? "This request is too large."
            : status === 500
              ? "The portal could not complete this request."
              : error.message,
    });
  });
  return app;
}

export default createApp();

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  createApp().listen(Number(process.env.PORT) || 5276, "0.0.0.0");
}
