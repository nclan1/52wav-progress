const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const http = require("node:http");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const password = "  mountain 雪 owner passphrase  ";
let browser,
  server,
  base,
  original,
  createApp,
  passwordHash,
  Redis,
  storageServer,
  storageBase;
const store = { values: new Map(), offset: 0, offline: false };

// Simulate the Redis REST service, not the SDK or the portal's auth code.
// Commands within /multi-exec execute synchronously, as one atomic transaction.
function redisCommand([command, key, value, ...options]) {
  const now = Date.now() + store.offset;
  let current = store.values.get(key);
  if (current?.expiresAt && current.expiresAt <= now) {
    store.values.delete(key);
    current = undefined;
  }
  switch (command.toUpperCase()) {
    case "GET":
      return current?.value ?? null;
    case "SET":
      assert.equal(options[0].toUpperCase(), "EX");
      store.values.set(key, {
        value,
        expiresAt: now + Number(options[1]) * 1000,
      });
      return "OK";
    case "DEL":
      return Number(store.values.delete(key));
    case "INCR": {
      const number = Number(current?.value ?? 0) + 1;
      store.values.set(key, {
        value: String(number),
        expiresAt: current?.expiresAt,
      });
      return number;
    }
    case "EXPIRE":
      assert.equal(options[0].toUpperCase(), "NX");
      if (!current || current.expiresAt) return 0;
      current.expiresAt = now + Number(value) * 1000;
      return 1;
    default:
      throw new Error(`Unexpected Redis command: ${command}`);
  }
}

before(async () => {
  ({ createApp } = await import("../server.mjs"));
  ({ Redis } = await import("@upstash/redis"));
  const { hashPassword } = await import("../password.mjs");
  passwordHash = await hashPassword(password);
  storageServer = http.createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    response.setHeader("Content-Type", "application/json");
    if (store.offline)
      return response
        .writeHead(503)
        .end(JSON.stringify({ error: "Simulated outage" }));
    const commands = JSON.parse(body);
    const result =
      request.url === "/multi-exec"
        ? commands.map((command) => ({ result: redisCommand(command) }))
        : { result: redisCommand(commands) };
    response.end(JSON.stringify(result));
  });
  await new Promise((resolve) => storageServer.listen(0, "127.0.0.1", resolve));
  storageBase = `http://127.0.0.1:${storageServer.address().port}`;
  original = JSON.parse(
    await fs.readFile(path.join(root, "data.json"), "utf8"),
  );
  server = http.createServer(async (request, response) => {
    let name = new URL(request.url, "http://localhost").pathname.replace(
      /^\/52wav-preview\//,
      "/",
    );
    if (name.endsWith("/")) name += "index.html";
    const file = path.resolve(root, "." + name);
    if (!file.startsWith(root + path.sep)) return response.writeHead(403).end();
    try {
      const types = {
        ".html": "text/html",
        ".js": "application/javascript",
        ".css": "text/css",
        ".json": "application/json",
      };
      response.setHeader(
        "Content-Type",
        types[path.extname(file)] || "application/octet-stream",
      );
      response.end(await fs.readFile(file));
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await new Promise((resolve) => server?.close(resolve));
  await new Promise((resolve) => storageServer?.close(resolve));
});

async function setup(options = {}) {
  store.offline = false;
  store.offset = 0;
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1100 },
    ...options,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const backend = {
    data: structuredClone(original),
    version: 1,
    failure: null,
    writes: 0,
    photos: new Map(),
    accessToken: "github_pat_simulated_repository_token",
    requests: [],
  };
  const fileSHA = () => backend.version.toString(16).padStart(40, "0");
  // Fixed asymmetric fixture: only one of Doublehead's two summits is complete.
  for (const entry of backend.data.entries) {
    entry.summits.forEach((summit) => {
      summit.done = false;
      summit.date = null;
    });
    entry.log = {
      date: null,
      route: "",
      miles: null,
      gainFt: null,
      note: "",
      photo: null,
    };
  }
  backend.data.entries.find((entry) => entry.id === 28).summits[0].done = true;
  backend.data.nextUp = [51, 52];
  await page.route("**/data.json", (route) =>
    route.fulfill({ json: backend.data }),
  );
  await page.route(
    "https://raw.githubusercontent.com/nclan1/52wav-progress/main/data.json?*",
    (route) => route.fulfill({ json: backend.data }),
  );
  await page.route(
    "https://raw.githubusercontent.com/nclan1/52wav-progress/main/photos/**",
    (route) => {
      const key = new URL(route.request().url()).pathname.split("/main/")[1];
      return route.fulfill({
        contentType: "image/jpeg",
        body: backend.photos.get(key),
      });
    },
  );
  const portal = http.createServer();
  await new Promise((resolve) => portal.listen(0, "127.0.0.1", resolve));
  const portalBase = `http://127.0.0.1:${portal.address().port}`;
  page.portalBase = portalBase;
  // Keep the local test portal isolated from the published redirect target.
  await page.route("**/admin/config.json", (route) =>
    route.fulfill({ json: { portalOrigin: null } }),
  );
  const env = {
    PORTAL_ORIGIN: portalBase,
    AUTH_SECRET: "simulated-auth-secret-with-more-than-32-characters",
    OWNER_PASSWORD_HASH: passwordHash,
    GITHUB_TOKEN: backend.accessToken,
    KV_REST_API_URL: "https://redis.example",
    KV_REST_API_TOKEN: "simulated-storage-token",
  };
  const redis = new Redis({
    url: storageBase,
    token: "simulated-storage-token",
    retry: false,
    enableAutoPipelining: false,
  });
  const mockGitHub = async (input, options) => {
    const url = new URL(input);
    backend.requests.push({ url: url.href, method: options.method || "GET" });
    assert.equal(url.origin, "https://api.github.com");
    assert.equal(
      options.headers.Authorization,
      `Bearer ${backend.accessToken}`,
    );
    if (backend.revoked) return Response.json({}, { status: 401 });
    const file = url.pathname.split("/contents/")[1];
    assert.ok(
      file === "data.json" || /^photos\/\d+-[a-f0-9-]{36}\.jpg$/.test(file),
    );
    if (!options.method || options.method === "GET")
      return Response.json({
        sha: fileSHA(),
        content: Buffer.from(JSON.stringify(backend.data)).toString("base64"),
      });
    if (backend.failure === "network")
      throw new Error("Simulated dropped connection");
    if (backend.failure)
      return Response.json(
        { message: "Test failure" },
        { status: backend.failure },
      );
    const payload = JSON.parse(options.body);
    assert.equal(payload.branch, "main");
    if (file === "data.json") {
      if (backend.conflictOnWrite) backend.version++;
      if (payload.sha !== fileSHA()) return Response.json({}, { status: 409 });
      backend.data = JSON.parse(
        Buffer.from(payload.content, "base64").toString("utf8"),
      );
      backend.version++;
    } else {
      backend.photos.set(file, Buffer.from(payload.content, "base64"));
    }
    backend.writes++;
    return Response.json({ content: { sha: fileSHA() } });
  };
  let handler = createApp({ env, fetchImpl: mockGitHub, redis });
  portal.on("request", (request, response) => handler(request, response));
  return {
    page,
    backend,
    portalBase,
    env,
    redis,
    restart: (overrides = {}) => {
      handler = createApp({
        env: { ...env, ...overrides },
        fetchImpl: mockGitHub,
        redis,
      });
    },
    close: async () => {
      await context.close();
      await new Promise((resolve) => portal.close(resolve));
    },
  };
}

async function connect(page) {
  await page.goto(`${page.portalBase}/admin/`);
  await page.getByLabel("Owner password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.locator("#workspace").waitFor({ state: "visible" });
}

test("map uses triangles and responsive, bounded trackpad/line-mode zoom", async () => {
  const app = await setup();
  try {
    const { page } = app;
    await page.goto(base);
    await page.locator("#main").waitFor({ state: "visible" });
    assert.equal(await page.locator(".pin path.outer").count(), 52);
    assert.equal(
      await page.locator('.pin.partial[data-id="28"] .half').count(),
      1,
    );
    const result = await page.evaluate(async () => {
      const map = document.getElementById("map"),
        geography = document.getElementById("geography");
      const box = map.getBoundingClientRect();
      const width = () =>
        Number(geography.getAttribute("viewBox").split(" ")[2]);
      const wheel = (deltaY, deltaMode = 0) =>
        map.dispatchEvent(
          new WheelEvent("wheel", {
            deltaY,
            deltaMode,
            clientX: box.x + box.width / 2,
            clientY: box.y + box.height / 2,
            cancelable: true,
          }),
        );
      const before = width();
      for (let i = 0; i < 30; i++) wheel(-2);
      await new Promise(requestAnimationFrame);
      const after = width();
      document.getElementById("reset-map").click();
      wheel(-3, 1);
      await new Promise(requestAnimationFrame);
      const lines = width();
      for (let i = 0; i < 30; i++) wheel(-2000);
      await new Promise(requestAnimationFrame);
      const maximumZoom = width();
      for (let i = 0; i < 30; i++) wheel(2000);
      await new Promise(requestAnimationFrame);
      return { before, after, lines, maximumZoom, reset: width() };
    });
    assert.equal(result.before, 700);
    assert.ok(
      result.after < 525 && result.after > 400,
      "A small trackpad gesture should make a noticeable, controlled zoom",
    );
    assert.ok(
      result.lines < 550,
      "Line-mode mouse wheels must not be treated as tiny pixel deltas",
    );
    assert.equal(result.maximumZoom, 87.5);
    assert.equal(result.reset, 700);
    await page.locator('.pin[data-id="37"]').focus();
    await page.keyboard.press("Enter");
    assert.equal(
      await page.locator("#detail-name").textContent(),
      "Mt. Willard",
    );
  } finally {
    await app.close();
  }
});

test("owner saves Unicode logs and bundle completion; visitors and fallback see saved values", async () => {
  const app = await setup();
  try {
    const { page, backend } = app;
    await connect(page);
    await page.locator('.peak[data-id="28"]').click();
    await page.locator("#summit-1").check();
    await page.locator("#summit-date-1").fill("2026-11-28");
    await page.locator("#miles").fill("7.25");
    await page.locator("#gain").fill("2301");
    await page.locator("#route").fill("North loop → South descent");
    await page
      .locator("#note")
      .fill('雪 & sunshine <img src=x onerror="window.bad=true">');
    await page.locator("#save").click();
    await page.getByRole("status").filter({ hasText: "Saved." }).waitFor();
    assert.equal(backend.writes, 1);
    assert.deepEqual(backend.data.nextUp, [51, 52]);
    const saved = backend.data.entries.find((entry) => entry.id === 28);
    assert.equal(saved.log.miles, 7.25);
    assert.equal(saved.log.gainFt, 2301);
    assert.equal(
      saved.summits[0].date,
      null,
      "Do not invent dates for already-completed summits",
    );
    assert.equal(saved.summits[1].date, "2026-11-28");
    assert.equal(saved.log.date, null, "Blank log date stays unknown");
    await page.goto(`${base}/52wav-preview/`);
    await page.locator("#main").waitFor({ state: "visible" });
    assert.equal(await page.locator("#complete-total").textContent(), "1");
    assert.equal(await page.locator("#miles-total").textContent(), "7.3");
    assert.equal(await page.locator("#gain-total").textContent(), "2,301");
    await page.locator('.pin[data-id="28"]').focus();
    await page.keyboard.press("Enter");
    assert.match(
      await page.locator(".trip-note").textContent(),
      /雪 & sunshine <img/,
    );
    assert.equal(await page.locator(".trip-note img").count(), 0);
  } finally {
    await app.close();
  }
});

test("personal view ratings save, reload, appear only with notes, and can be cleared", async () => {
  const app = await setup();
  try {
    const { page, backend } = app;
    assert.ok(
      original.entries.every(
        (entry) =>
          !("viewRating" in entry) &&
          !("viewRatingSource" in entry) &&
          entry.log.viewRating === null,
      ),
    );
    await connect(page);
    assert.equal(await page.locator("#view-rating").inputValue(), "");
    await page.locator("#view-rating").fill("8");
    await page.locator("#save").click();
    await page.getByRole("status").filter({ hasText: "Saved." }).waitFor();
    assert.equal(
      backend.data.entries.find((entry) => entry.id === 51).log.viewRating,
      8,
    );
    await page.reload();
    await page.locator("#workspace").waitFor({ state: "visible" });
    assert.equal(await page.locator("#view-rating").inputValue(), "8");
    for (const site of [base, `${base}/52wav-preview/`]) {
      await page.goto(site);
      await page.locator("#main").waitFor({ state: "visible" });
      await page.locator('.pin[data-id="51"]').focus();
      await page.keyboard.press("Enter");
      assert.deepEqual(
        await page.locator("#detail-content > dl dt").allTextContents(),
        ["Elevation", "Range", "Town"],
      );
      assert.equal(
        await page
          .locator(".empty-log dt", { hasText: "My view rating" })
          .locator("+ dd")
          .textContent(),
        "8 / 10",
      );
    }
    await page.goto(`${page.portalBase}/admin/`);
    await page.locator("#workspace").waitFor({ state: "visible" });
    await page.locator("#view-rating").fill("");
    await page.locator("#save").click();
    await page.getByRole("status").filter({ hasText: "Saved." }).waitFor();
    assert.equal(
      backend.data.entries.find((entry) => entry.id === 51).log.viewRating,
      null,
    );
    await page.goto(base);
    await page.locator("#main").waitFor({ state: "visible" });
    await page.locator('.pin[data-id="51"]').focus();
    await page.keyboard.press("Enter");
    assert.equal(
      await page
        .locator("#detail-content")
        .getByText("8 / 10", { exact: true })
        .count(),
      0,
    );
  } finally {
    await app.close();
  }
});

test("password login rejects guesses; private sessions survive reload and restart but sign out revokes them", async () => {
  const app = await setup();
  try {
    const { page, backend } = app;
    await page.goto(`${page.portalBase}/admin/`);
    await page.locator("#password").fill(password.trim());
    await page.locator("#connect").click();
    await page
      .getByRole("alert")
      .filter({ hasText: "Incorrect password" })
      .waitFor();
    assert.equal(await page.locator("#password").inputValue(), "");
    assert.equal(await page.locator("#workspace").isVisible(), false);
    assert.equal(backend.writes, 0);
    assert.equal(backend.requests.length, 0);
    assert.equal(
      (await page.request.get(`${page.portalBase}/api/log`)).status(),
      401,
    );
    await connect(page);
    const storage = await page.evaluate(() => ({
      local: Object.values(localStorage),
      session: Object.values(sessionStorage),
      cookie: document.cookie,
    }));
    assert.deepEqual(storage.local, []);
    assert.deepEqual(storage.session, []);
    assert.ok(!storage.cookie.includes("52wav-session"));
    assert.equal(await page.locator("#password").inputValue(), "");
    const cookie = (await page.context().cookies()).find(
      (item) => item.name === "52wav-session",
    );
    assert.equal(cookie.httpOnly, true);
    assert.equal(cookie.sameSite, "Strict");
    assert.match(cookie.value, /^[A-Za-z0-9_-]{43}$/);
    assert.ok(!cookie.value.includes(backend.accessToken));
    assert.ok(
      !(
        await (await page.request.get(`${page.portalBase}/api/session`)).text()
      ).includes(backend.accessToken),
    );
    app.restart();
    await page.reload();
    await page.locator("#workspace").waitFor({ state: "visible" });
    await page.locator("#sign-out").click();
    await page.getByRole("status").filter({ hasText: "Signed out." }).waitFor();
    assert.equal(
      (await page.request.get(`${page.portalBase}/api/log`)).status(),
      401,
    );
    assert.equal(
      (
        await fetch(`${page.portalBase}/api/log`, {
          headers: { Cookie: `${cookie.name}=${cookie.value}` },
        })
      ).status,
      401,
      "Signing out revokes even a copied cookie",
    );
    await page.reload();
    await page.locator("#connect:enabled").waitFor();
    assert.equal(await page.locator("#workspace").isVisible(), false);
  } finally {
    await app.close();
  }
});

test("stale saves and uncertain writes preserve drafts and prevent silent overwrites", async () => {
  const app = await setup();
  try {
    const { page, backend } = app;
    await connect(page);
    await page.locator("#note").fill("Do not lose this draft");
    backend.version++;
    await page.locator("#save").click();
    await page.getByRole("alert").filter({ hasText: "log changed" }).waitFor();
    assert.equal(backend.writes, 0);
    assert.equal(
      await page.locator("#note").inputValue(),
      "Do not lose this draft",
    );
    assert.equal(await page.locator("#save").isDisabled(), true);
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#reload").click();
    await page
      .getByRole("status")
      .filter({ hasText: "Loaded the latest" })
      .waitFor();
    await page.locator("#note").fill("Another draft");
    backend.failure = 500;
    await page.locator("#save").click();
    await page
      .getByRole("alert")
      .filter({ hasText: "could not be confirmed" })
      .waitFor();
    assert.equal(await page.locator("#note").inputValue(), "Another draft");
    assert.equal(await page.locator("#save").isDisabled(), true);
  } finally {
    await app.close();
  }
});

test("denied writes retain drafts; zero values and an empty next outing save correctly", async () => {
  const app = await setup();
  try {
    const { page, backend } = app;
    backend.data.nextUp = [51];
    await connect(page);
    await page.locator("#next-up").uncheck();
    await page.locator("#miles").fill("0");
    await page.locator("#gain").fill("0");
    await page
      .locator("#note")
      .fill("Keep this draft if GitHub denies the save.");
    backend.failure = 403;
    await page.locator("#save").click();
    await page
      .getByRole("alert")
      .filter({ hasText: "denied access" })
      .waitFor();
    assert.equal(backend.writes, 0);
    assert.equal(
      await page.locator("#note").inputValue(),
      "Keep this draft if GitHub denies the save.",
    );
    backend.failure = null;
    await page.locator("#save").click();
    await page.getByRole("status").filter({ hasText: "Saved." }).waitFor();
    const entry = backend.data.entries.find((entry) => entry.id === 51);
    assert.equal(entry.log.miles, 0);
    assert.equal(entry.log.gainFt, 0);
    assert.deepEqual(backend.data.nextUp, []);
    await page.locator("#miles").fill("");
    await page.locator("#gain").fill("");
    await page.locator("#save").click();
    await page.getByRole("status").filter({ hasText: "Saved." }).waitFor();
    assert.equal(
      backend.data.entries.find((entry) => entry.id === 51).log.miles,
      null,
    );
    assert.equal(
      backend.data.entries.find((entry) => entry.id === 51).log.gainFt,
      null,
    );
  } finally {
    await app.close();
  }
});

test("photo upload is resized JPEG and saved with the selected peak", async () => {
  const app = await setup();
  try {
    const { page, backend } = app;
    await connect(page);
    const png = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 2400;
      canvas.height = 1200;
      canvas.getContext("2d").fillRect(0, 0, 2400, 1200);
      return canvas.toDataURL("image/png").split(",")[1];
    });
    await page.locator("#photo").setInputFiles({
      name: "summit.png",
      mimeType: "image/png",
      buffer: Buffer.from(png, "base64"),
    });
    await page.getByRole("status").filter({ hasText: "Photo ready" }).waitFor();
    assert.equal(await page.locator("#photo-preview").isVisible(), true);
    await page.locator("#photo-alt").fill("A view across the lake");
    await page.locator("#save").click();
    await page.getByRole("status").filter({ hasText: "Saved." }).waitFor();
    const photo = backend.data.entries.find((entry) => entry.id === 51).log
      .photo;
    assert.match(photo.url, /\/photos\/51-.*\.jpg$/);
    assert.equal(photo.alt, "A view across the lake");
    assert.deepEqual(
      backend.data.nextUp,
      [51, 52],
      "Editing a log must not reorder the next outing",
    );
    const bytes = [...backend.photos.values()][0];
    assert.equal(bytes.readUInt16BE(0), 0xffd8);
    const dimensions = await page.evaluate(async (base64) => {
      const blob = new Blob(
        [Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))],
        { type: "image/jpeg" },
      );
      const image = await createImageBitmap(blob);
      return [image.width, image.height];
    }, bytes.toString("base64"));
    assert.deepEqual(dimensions, [1600, 800]);
    await page.locator("#remove-photo").click();
    await page.locator("#save").click();
    await page.getByRole("status").filter({ hasText: "Saved." }).waitFor();
    assert.equal(
      backend.data.entries.find((entry) => entry.id === 51).log.photo,
      null,
    );
  } finally {
    await app.close();
  }
});

test("mobile details remain keyboard accessible, empty next outing and load failure are handled", async () => {
  const app = await setup({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    const { page, backend } = app;
    backend.data.nextUp = [];
    await page.goto(base);
    await page.locator("#main").waitFor({ state: "visible" });
    assert.equal(await page.locator("#next-button").isDisabled(), true);
    await page.locator('.pin[data-id="28"]').dispatchEvent("click");
    assert.equal(await page.getByRole("dialog").isVisible(), true);
    assert.match(
      await page.locator(".status").textContent(),
      /Partially complete/,
    );
    await page.keyboard.press("Escape");
    assert.equal(await page.getByRole("dialog").count(), 0);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    await page.route("**/data.json", (route) =>
      route.fulfill({ status: 503, body: "Unavailable" }),
    );
    await page.reload();
    await page
      .getByRole("alert")
      .filter({ hasText: "could not be loaded" })
      .waitFor();
    assert.equal(await page.locator("#main").isVisible(), false);
  } finally {
    await app.close();
  }
});

test("login throttling is shared across restarts and clients, expires without extending lockout, and fails closed", async () => {
  const app = await setup();
  try {
    const { page, backend, portalBase } = app;
    const login = (value = "wrong-password", origin = portalBase) =>
      page.request.post(`${portalBase}/api/auth/login`, {
        headers: origin ? { Origin: origin } : {},
        data: { password: value },
      });
    assert.equal(
      (await login(password, "https://attacker.example")).status(),
      403,
    );
    assert.equal((await login(password, null)).status(), 403);
    assert.equal(
      (
        await page.request.post(`${portalBase}/api/auth/login`, {
          headers: { Origin: portalBase, "Content-Type": "text/plain" },
          data: "password=guess",
        })
      ).status(),
      415,
    );
    const malformed = await page.request.post(`${portalBase}/api/auth/login`, {
      headers: { Origin: portalBase, "Content-Type": "application/json" },
      data: '{"password":"do-not-echo-this"',
    });
    assert.equal(malformed.status(), 400);
    assert.ok(!(await malformed.text()).includes("do-not-echo-this"));
    assert.equal(
      (
        await page.request.post(`${portalBase}/api/auth/login`, {
          headers: { Origin: portalBase },
          data: { password: "a".repeat(3000) },
        })
      ).status(),
      413,
    );
    // Concurrent attempts must not bypass the shared allowance.
    assert.deepEqual(
      (await Promise.all(Array.from({ length: 10 }, () => login()))).map((r) =>
        r.status(),
      ),
      Array(10).fill(401),
    );
    app.restart();
    const limited = await login(password);
    assert.equal(limited.status(), 429);
    assert.equal(limited.headers()["retry-after"], "900");
    const otherClient = await fetch(`${portalBase}/api/auth/login`, {
      method: "POST",
      headers: {
        Origin: portalBase,
        "Content-Type": "application/json",
        "X-Forwarded-For": "203.0.113.42",
      },
      body: JSON.stringify({ password }),
    });
    assert.equal(otherClient.status, 429);
    await page.goto(`${portalBase}/admin/`);
    await page.locator("#password").fill(password);
    await page.locator("#connect").click();
    await page
      .getByRole("alert")
      .filter({ hasText: "Wait 15 minutes" })
      .waitFor();
    assert.equal(await page.locator("#workspace").isVisible(), false);
    store.offset = 901000;
    assert.equal(
      (await login(password)).status(),
      200,
      "Blocked attempts do not extend the first window's expiry",
    );
    store.offline = true;
    assert.equal((await login(password)).status(), 503);
    assert.equal(
      (await page.request.get(`${portalBase}/api/log`)).status(),
      503,
    );
    store.offline = false;
    assert.equal(
      (await page.request.get(`${portalBase}/api/log`)).status(),
      200,
    );
    assert.equal(backend.writes, 0);
  } finally {
    store.offline = false;
    await app.close();
  }
});

test("write APIs reject cross-site requests, invalid edits, arbitrary paths, and stale versions", async () => {
  const app = await setup();
  try {
    const { page, backend, portalBase } = app;
    await connect(page);
    const { sha } = await (
      await page.request.get(`${portalBase}/api/log`)
    ).json();
    const entry = backend.data.entries.find((item) => item.id === 28);
    const edit = {
      sha,
      id: entry.id,
      log: { ...entry.log, note: "Valid Unicode 雪", miles: 0 },
      summits: entry.summits.map(({ done, date }) => ({ done, date })),
      nextUp: [51, 52],
    };
    const put = (data, origin = portalBase) =>
      page.request.put(`${portalBase}/api/log`, {
        data,
        headers: origin ? { Origin: origin } : {},
      });
    assert.equal((await put(edit, "https://attacker.example")).status(), 403);
    assert.equal((await put(edit, null)).status(), 403);
    assert.equal(
      (
        await page.request.post(`${portalBase}/api/auth/logout`, {
          data: {},
          headers: { Origin: "https://attacker.example" },
        })
      ).status(),
      403,
    );
    for (const bad of [
      { ...edit, path: "admin/admin.js" },
      { ...edit, id: 53 },
      { ...edit, summits: [edit.summits[0]] },
      { ...edit, nextUp: [51, 51] },
      { ...edit, log: { ...edit.log, date: "2026-02-30" } },
      { ...edit, log: { ...edit.log, miles: -1 } },
      { ...edit, log: { ...edit.log, gainFt: 1.5 } },
      ...[0, 11, 7.5, "8"].map((viewRating) => ({
        ...edit,
        log: { ...edit.log, viewRating },
      })),
      {
        ...edit,
        log: {
          ...edit.log,
          photo: {
            url: "https://attacker.example/tracking.jpg",
            alt: "Not a summit photo",
          },
        },
      },
      {
        ...edit,
        summits: edit.summits.map((summit) => ({
          ...summit,
          name: "Forged peak name",
        })),
      },
    ])
      assert.equal((await put(bad)).status(), 400);
    const badPhoto = await page.request.post(`${portalBase}/api/photos`, {
      data: {
        sha,
        id: 28,
        content: Buffer.from("not a jpeg").toString("base64"),
      },
      headers: { Origin: portalBase },
    });
    assert.equal(badPhoto.status(), 400);
    assert.equal(backend.writes, 0);
    const before = structuredClone(backend.data);
    assert.equal((await put(edit)).status(), 200);
    assert.equal(backend.writes, 1);
    const expected = structuredClone(before);
    expected.entries.find((item) => item.id === 28).log = edit.log;
    delete expected.seedNote;
    assert.deepEqual(
      backend.data,
      expected,
      "Only requested log fields change; preserve official list metadata and other peaks",
    );
    assert.equal(
      (await put(edit)).status(),
      409,
      "The server, not just the browser, rejects stale saves",
    );
    assert.equal(backend.writes, 1);
    const current = await (
      await page.request.get(`${portalBase}/api/log`)
    ).json();
    backend.conflictOnWrite = true;
    assert.equal(
      (await put({ ...edit, sha: current.sha })).status(),
      409,
      "GitHub SHA still protects a race after the server's preflight read",
    );
    assert.equal(backend.writes, 1);
  } finally {
    await app.close();
  }
});

test("tampered or expired sessions fail closed; revocation and failed sign out retain drafts", async () => {
  const app = await setup();
  try {
    const { page, backend, portalBase, env } = app;
    await connect(page);
    const cookie = (await page.context().cookies()).find(
      (item) => item.name === "52wav-session",
    );
    for (const value of [
      "forged",
      cookie.value.slice(0, -1) + (cookie.value.endsWith("A") ? "B" : "A"),
    ]) {
      const result = await fetch(`${portalBase}/api/log`, {
        headers: { Cookie: `${cookie.name}=${value}` },
      });
      assert.equal(result.status, 401);
    }
    store.offset = 8 * 60 * 60 * 1000 + 1;
    assert.equal(
      (await page.request.get(`${portalBase}/api/log`)).status(),
      401,
    );
    store.offset = 0;
    await connect(page);
    app.restart({ AUTH_SECRET: env.AUTH_SECRET + "rotated" });
    assert.equal(
      (await page.request.get(`${portalBase}/api/log`)).status(),
      401,
    );
    app.restart();
    const { hashPassword } = await import("../password.mjs");
    app.restart({
      OWNER_PASSWORD_HASH: await hashPassword("another unique owner password"),
    });
    assert.equal(
      (await page.request.get(`${portalBase}/api/log`)).status(),
      401,
    );
    app.restart();
    await page.locator("#note").fill("Keep this draft if the session ends");
    // Revoke the session in the server's shared store through the public logout API.
    await page.request.post(`${portalBase}/api/auth/logout`, {
      headers: { Origin: portalBase },
      data: {},
    });
    await page.locator("#save").click();
    await page
      .getByRole("alert")
      .filter({ hasText: "session has expired" })
      .waitFor();
    assert.equal(
      await page.locator("#note").inputValue(),
      "Keep this draft if the session ends",
    );
    assert.equal(backend.writes, 0);
    await page.route("**/api/auth/logout", (route) => route.abort());
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#sign-out").click();
    await page
      .getByRole("alert")
      .filter({ hasText: "Sign out could not be confirmed" })
      .waitFor();
    assert.equal(
      await page.locator("#note").inputValue(),
      "Keep this draft if the session ends",
    );
  } finally {
    await app.close();
  }
});

test("production requires HTTPS configuration and sets secure host-only cookies without leaking credentials", async () => {
  const listener = http.createServer();
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const address = `http://127.0.0.1:${listener.address().port}`;
  const env = {
    PORTAL_ORIGIN: address.replace("http:", "https:"),
    AUTH_SECRET: "a-production-test-secret-longer-than-32-characters",
    OWNER_PASSWORD_HASH: passwordHash,
    GITHUB_TOKEN: "github_pat_production_test",
    KV_REST_API_URL: "https://redis.example",
    KV_REST_API_TOKEN: "production-test-storage-token",
    NODE_ENV: "production",
  };
  const redis = new Redis({
    url: storageBase,
    token: "simulated-storage-token",
    retry: false,
    enableAutoPipelining: false,
  });
  let handler = createApp({
    env,
    redis,
    fetchImpl: () => {
      throw new Error("No GitHub request expected");
    },
  });
  listener.on("request", (request, response) => handler(request, response));
  try {
    const signIn = await fetch(`${address}/api/auth/login`, {
      method: "POST",
      headers: {
        Origin: env.PORTAL_ORIGIN,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ password }),
    });
    assert.equal(signIn.status, 200);
    assert.deepEqual(await signIn.json(), { authenticated: true });
    const sessionCookie = signIn.headers
      .getSetCookie()
      .find((item) => item.startsWith("__Host-52wav-session="));
    assert.ok(sessionCookie);
    assert.match(sessionCookie, /; Secure/i);
    assert.match(sessionCookie, /; HttpOnly/i);
    assert.match(sessionCookie, /; SameSite=Strict/i);
    assert.ok(!/; Domain=/i.test(sessionCookie));
    assert.match(sessionCookie, /; Max-Age=28800/i);
    assert.ok(!sessionCookie.includes(env.GITHUB_TOKEN));
    const current = await fetch(`${address}/api/session`, {
      headers: { Cookie: sessionCookie.split(";")[0] },
    });
    assert.deepEqual(await current.json(), { authenticated: true });
    const forgedHostStatus = await new Promise((resolve, reject) => {
      http
        .get(
          `${address}/api/session`,
          {
            headers: {
              Host: "attacker.example",
              "X-Forwarded-Host": new URL(env.PORTAL_ORIGIN).host,
            },
          },
          (response) => {
            response.resume();
            resolve(response.statusCode);
          },
        )
        .on("error", reject);
    });
    assert.equal(forgedHostStatus, 421);
    handler = createApp({
      env: { ...env, PORTAL_ORIGIN: "http://owner.example" },
    });
    assert.equal((await fetch(`${address}/api/session`)).status, 503);
    for (const overrides of [
      { OWNER_PASSWORD_HASH: "plaintext-is-not-a-hash" },
      { GITHUB_TOKEN: "ghp_broad_classic_token" },
      { KV_REST_API_TOKEN: "" },
    ]) {
      handler = createApp({ env: { ...env, ...overrides } });
      assert.equal((await fetch(`${address}/api/session`)).status, 503);
    }
    handler = createApp({ env: {} });
    assert.equal((await fetch(`${address}/api/session`)).status, 503);
    const source = await (await fetch(`${address}/admin/admin.js`)).text();
    assert.ok(!source.includes("Authorization:"));
    for (const value of [
      env.GITHUB_TOKEN,
      env.OWNER_PASSWORD_HASH,
      env.AUTH_SECRET,
      env.KV_REST_API_TOKEN,
    ])
      assert.ok(!source.includes(value));
    assert.equal((await fetch(`${address}/server.mjs`)).status, 404);
    assert.equal((await fetch(`${address}/password.mjs`)).status, 404);
    assert.equal((await fetch(`${address}/.env.local`)).status, 404);
  } finally {
    await new Promise((resolve) => listener.close(resolve));
  }
});

test("Pages portals redirect to the configured HTTPS host without forwarding query parameters", async () => {
  const app = await setup({
    viewport: { width: 390, height: 844 },
    isMobile: true,
  });
  try {
    const { page } = app;
    await page.route("**/admin/config.json", (route) =>
      route.fulfill({ json: { portalOrigin: "https://owner.example" } }),
    );
    await page.route("https://owner.example/admin/", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<h1>Hosted owner portal</h1>",
      }),
    );
    await page.goto(`${base}/52wav-preview/admin/?untrusted=do-not-forward`);
    await page.getByRole("heading", { name: "Hosted owner portal" }).waitFor();
    assert.equal(page.url(), "https://owner.example/admin/");
    await page.route("**/admin/config.json", (route) =>
      route.fulfill({ json: { portalOrigin: null } }),
    );
    await page.goto(`${base}/admin/`);
    await page
      .getByRole("alert")
      .filter({ hasText: "unavailable on this host" })
      .waitFor();
    assert.equal(await page.locator("#connect").isDisabled(), true);
    assert.equal(await page.locator("#password").isDisabled(), true);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
  } finally {
    await app.close();
  }
});
