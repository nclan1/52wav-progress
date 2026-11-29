const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const http = require("node:http");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
let browser, server, base, original;

before(async () => {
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
});

async function setup(options = {}) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1100 },
    ...options,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const backend = {
    data: structuredClone(original),
    version: 1,
    user: 144292887,
    failure: null,
    writes: 0,
    photos: new Map(),
  };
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
  await page.route("https://api.github.com/**", async (route) => {
    const request = route.request();
    if (new URL(request.url()).pathname === "/user")
      return route.fulfill({ json: { id: backend.user } });
    const file = new URL(request.url()).pathname.split("/contents/")[1];
    if (request.method() === "GET")
      return route.fulfill({
        json: {
          sha: `version-${backend.version}`,
          content: Buffer.from(JSON.stringify(backend.data)).toString("base64"),
        },
      });
    if (backend.failure === "network") return route.abort("failed");
    if (backend.failure)
      return route.fulfill({
        status: backend.failure,
        json: { message: "Test failure" },
      });
    const payload = request.postDataJSON();
    assert.equal(payload.branch, "main");
    if (file === "data.json") {
      if (payload.sha !== `version-${backend.version}`)
        return route.fulfill({ status: 409, json: {} });
      backend.data = JSON.parse(
        Buffer.from(payload.content, "base64").toString("utf8"),
      );
      backend.version++;
    } else {
      backend.photos.set(file, Buffer.from(payload.content, "base64"));
    }
    backend.writes++;
    return route.fulfill({
      json: { content: { sha: `version-${backend.version}` } },
    });
  });
  return { page, backend, close: () => context.close() };
}

async function connect(page) {
  await page.goto(`${base}/admin/`);
  await page.locator("#token").fill("test-token-not-a-secret");
  await page.getByRole("button", { name: "Connect GitHub" }).click();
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

test("unauthorized users cannot open editor; sign out and reload clear access", async () => {
  const app = await setup();
  try {
    const { page, backend } = app;
    backend.user = 12345;
    await page.goto(`${base}/admin/`);
    await page.locator("#token").fill("wrong-user-token");
    await page.locator("#connect").click();
    await page.getByRole("alert").filter({ hasText: "Only Nolan" }).waitFor();
    assert.equal(await page.locator("#workspace").isVisible(), false);
    assert.equal(backend.writes, 0);
    backend.user = 144292887;
    await connect(page);
    const storage = await page.evaluate(() => ({
      local: Object.values(localStorage),
      session: Object.values(sessionStorage),
      field: document.getElementById("token").value,
    }));
    assert.deepEqual(storage, { local: [], session: [], field: "" });
    await page.locator("#sign-out").click();
    assert.equal(await page.locator("#workspace").isVisible(), false);
    await page.reload();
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
