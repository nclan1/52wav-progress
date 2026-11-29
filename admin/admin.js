"use strict";

const repository = "nclan1/52wav-progress";
const apiRoot = `https://api.github.com/repos/${repository}`;
const $ = (id) => document.getElementById(id);
let token = "";
let data = null;
let sha = "";
let selected = null;
let dirty = false;
let saving = false;
let needsReload = false;
let photoBlob = null;
let photoURL = null;
let removePhoto = false;

function message(text, error = false) {
  $("message").textContent = text;
  $("message").setAttribute("role", error ? "alert" : "status");
}

async function api(path, options = {}) {
  const response = await fetch(
    path.startsWith("/")
      ? `https://api.github.com${path}`
      : `${apiRoot}/${path}`,
    {
      ...options,
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        Authorization: `Bearer ${token}`,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
      },
    },
  );
  if (!response.ok) {
    const error = new Error(
      response.status === 401
        ? "This token is invalid or expired. Sign out and reconnect with a new token."
        : response.status === 409
          ? "The log changed since you opened it. Your edits are still here; copy them before reloading the latest data."
          : response.status === 403 || response.status === 404
            ? "GitHub denied access. Use a token for 52wav-progress with Contents: Read and write."
            : response.status === 429
              ? "GitHub is rate limiting requests. Wait before trying again."
              : `GitHub could not complete this request (HTTP ${response.status}). Your edits are still here.`,
    );
    error.status = response.status;
    throw error;
  }
  return response.json();
}

function decode(content) {
  return new TextDecoder().decode(
    Uint8Array.from(atob(content.replace(/\s/g, "")), (c) => c.charCodeAt(0)),
  );
}

function encode(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

function state(entry) {
  const count = entry.summits.filter((summit) => summit.done).length;
  return count === entry.summits.length
    ? "complete"
    : count
      ? "partial"
      : "not-started";
}

async function loadData() {
  const file = await api("contents/data.json?ref=main");
  const latest = JSON.parse(decode(file.content));
  if (latest.edition !== 2025 || latest.entries.length !== 52)
    throw new Error(
      "The log is not the expected 2025 list. Nothing was changed.",
    );
  data = latest;
  sha = file.sha;
  needsReload = false;
  dirty = false;
  renderList();
  showEntry(selected ?? data.nextUp[0] ?? data.entries[0].id);
}

function renderList() {
  const query = $("peak-search").value.trim().toLowerCase();
  $("peak-list").replaceChildren();
  for (const entry of data.entries.filter((entry) =>
    entry.name.toLowerCase().includes(query),
  )) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `peak ${state(entry)}`;
    button.dataset.id = entry.id;
    button.setAttribute("aria-current", String(entry.id === selected));
    const mark = document.createElement("span");
    mark.className = "peak-mark";
    mark.setAttribute("aria-hidden", "true");
    button.append(mark, document.createTextNode(entry.name));
    button.setAttribute(
      "aria-label",
      `${entry.name}, ${state(entry).replaceAll("-", " ")}`,
    );
    button.onclick = () => {
      if (
        saving ||
        (dirty && !confirm("Discard your unsaved changes and switch peaks?"))
      )
        return;
      showEntry(entry.id);
      message("");
    };
    $("peak-list").append(button);
  }
  $("no-peaks").hidden = $("peak-list").childElementCount !== 0;
  const complete = data.entries.filter(
    (entry) => state(entry) === "complete",
  ).length;
  const next = data.entries
    .filter((entry) => data.nextUp.includes(entry.id))
    .map((entry) => entry.name)
    .join(" & ");
  $("summary").textContent =
    `${complete} / 52 complete. Next outing: ${next || "not selected"}.`;
}

function clearPhoto() {
  if (photoURL) URL.revokeObjectURL(photoURL);
  photoURL = null;
  photoBlob = null;
  $("photo").value = "";
}

function showEntry(id) {
  clearPhoto();
  removePhoto = false;
  selected = id;
  dirty = false;
  const entry = data.entries.find((entry) => entry.id === id);
  $("entry-number").textContent = `Peak ${String(id).padStart(2, "0")} / 52`;
  $("entry-name").textContent = entry.name;
  $("entry-state").textContent = state(entry).replaceAll("-", " ");
  $("summits").replaceChildren();
  for (const [index, summit] of entry.summits.entries()) {
    const row = document.createElement("div");
    row.className = "summit-row";
    const checkLabel = document.createElement("label");
    checkLabel.className = "check";
    const check = document.createElement("input");
    check.type = "checkbox";
    check.id = `summit-${index}`;
    check.checked = summit.done;
    checkLabel.append(check, document.createTextNode(summit.name));
    const dateLabel = document.createElement("label");
    dateLabel.textContent = "Summit date";
    const date = document.createElement("input");
    date.type = "date";
    date.id = `summit-date-${index}`;
    date.value = summit.date || "";
    date.setAttribute("aria-label", `${summit.name} summit date`);
    dateLabel.append(date);
    row.append(checkLabel, dateLabel);
    $("summits").append(row);
  }
  $("next-up").checked = data.nextUp.includes(id);
  $("hike-date").value = entry.log.date || "";
  $("route").value = entry.log.route;
  $("miles").value = entry.log.miles ?? "";
  $("gain").value = entry.log.gainFt ?? "";
  $("note").value = entry.log.note;
  $("photo-alt").value = entry.log.photo?.alt || "";
  const url = entry.log.photo?.url || entry.log.photo;
  $("photo-preview").hidden = !url;
  if (url) $("photo-preview").src = url;
  else $("photo-preview").removeAttribute("src");
  $("photo-preview").alt =
    entry.log.photo?.alt || `Summit photo of ${entry.name}`;
  $("remove-photo").hidden = !url;
  $("save").disabled = needsReload;
  document
    .querySelectorAll(".peak")
    .forEach((button) =>
      button.setAttribute(
        "aria-current",
        String(Number(button.dataset.id) === id),
      ),
    );
}

$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!isSecureContext) return;
  token = $("token").value.trim();
  $("token").value = "";
  $("connect").disabled = true;
  message("Connecting to GitHub…");
  try {
    const user = await api("/user");
    if (user.id !== 144292887)
      throw new Error(
        "Only Nolan’s GitHub account (nclan1) can use this portal.",
      );
    await loadData();
    $("login").hidden = true;
    $("workspace").hidden = false;
    $("sign-out").hidden = false;
    $("entry-name").setAttribute("tabindex", "-1");
    $("entry-name").focus();
    message("Connected as nclan1. Choose a peak to edit.");
  } catch (error) {
    token = "";
    message(
      error.message || "Could not connect to GitHub. Check your connection.",
      true,
    );
  } finally {
    $("connect").disabled = false;
  }
});

$("sign-out").onclick = () => {
  if (saving || (dirty && !confirm("Sign out and discard unsaved changes?")))
    return;
  token = "";
  data = null;
  sha = "";
  selected = null;
  dirty = false;
  clearPhoto();
  $("editor").reset();
  $("photo-preview").removeAttribute("src");
  $("summits").replaceChildren();
  $("peak-list").replaceChildren();
  $("workspace").hidden = true;
  $("sign-out").hidden = true;
  $("login").hidden = false;
  $("token").focus();
  message("Signed out. Your token has been cleared.");
};

$("peak-search").oninput = () => data && renderList();
$("editor").addEventListener("input", () => {
  dirty = true;
});
$("editor").addEventListener("change", () => {
  dirty = true;
});
window.addEventListener("beforeunload", (event) => {
  if (dirty || saving) {
    event.preventDefault();
    event.returnValue = "";
  }
});

$("reload").onclick = async () => {
  if (
    saving ||
    (dirty &&
      !confirm("Discard unsaved changes and load the latest saved log?"))
  )
    return;
  saving = true;
  $("reload").disabled = true;
  $("sign-out").disabled = true;
  $("editor-fields").disabled = true;
  try {
    await loadData();
    message("Loaded the latest saved log.");
  } catch (error) {
    message(error.message, true);
  } finally {
    saving = false;
    $("reload").disabled = false;
    $("sign-out").disabled = false;
    $("editor-fields").disabled = false;
  }
};

$("photo").onchange = async () => {
  const file = $("photo").files[0];
  if (!file) return;
  if (
    !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
    file.size > 10 * 1024 * 1024
  ) {
    $("photo").value = "";
    message("Choose a JPEG, PNG, or WebP photo no larger than 10 MB.", true);
    return;
  }
  $("editor-fields").disabled = true;
  $("reload").disabled = true;
  $("sign-out").disabled = true;
  saving = true;
  message("Preparing photo…");
  try {
    const image = await createImageBitmap(file, {
      imageOrientation: "from-image",
    });
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    context.fillStyle = "#e9e7e3";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    image.close();
    const blob = await new Promise((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.8),
    );
    if (!blob || blob.size > 1024 * 1024)
      throw new Error(
        "This photo is too detailed to upload. Choose a smaller image.",
      );
    clearPhoto();
    photoBlob = blob;
    photoURL = URL.createObjectURL(blob);
    removePhoto = false;
    $("photo-preview").src = photoURL;
    $("photo-preview").alt = "New summit photo preview";
    $("photo-preview").hidden = false;
    $("remove-photo").hidden = false;
    dirty = true;
    message("Photo ready. Save changes to upload it with your log.");
  } catch (error) {
    message(
      error.message || "This image could not be opened. Try another photo.",
      true,
    );
  } finally {
    saving = false;
    $("editor-fields").disabled = false;
    $("reload").disabled = false;
    $("sign-out").disabled = false;
  }
};

$("remove-photo").onclick = () => {
  clearPhoto();
  removePhoto = true;
  dirty = true;
  $("photo-preview").hidden = true;
  $("photo-preview").removeAttribute("src");
  $("photo-alt").value = "";
  $("remove-photo").hidden = true;
};

$("editor").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (saving || needsReload || !token || !$("editor").reportValidity()) return;
  const updated = structuredClone(data);
  const entry = updated.entries.find((entry) => entry.id === selected);
  entry.summits.forEach((summit, index) => {
    summit.done = $(`summit-${index}`).checked;
    summit.date = $(`summit-date-${index}`).value || null;
  });
  entry.log.date = $("hike-date").value || null;
  entry.log.route = $("route").value.trim();
  entry.log.miles = $("miles").value === "" ? null : Number($("miles").value);
  entry.log.gainFt = $("gain").value === "" ? null : Number($("gain").value);
  entry.log.note = $("note").value.trim();
  if (removePhoto) entry.log.photo = null;
  if (entry.log.photo && !photoBlob) {
    entry.log.photo = {
      url: entry.log.photo.url || entry.log.photo,
      alt: $("photo-alt").value.trim() || `Summit photo of ${entry.name}`,
    };
  }
  if (!$("next-up").checked)
    updated.nextUp = updated.nextUp.filter((id) => id !== selected);
  else if (!updated.nextUp.includes(selected)) updated.nextUp.push(selected);
  // Initial confirmation notes must not contradict later edits.
  delete updated.seedNote;
  saving = true;
  $("editor-fields").disabled = true;
  $("reload").disabled = true;
  $("sign-out").disabled = true;
  message("Saving changes…");
  let writeStarted = false;
  try {
    // Check the loaded version before uploading a photo or writing anything.
    const latest = await api("contents/data.json?ref=main");
    if (latest.sha !== sha) {
      const error = new Error(
        "The log changed since you opened it. Your edits are still here; copy them before reloading the latest data.",
      );
      error.status = 409;
      throw error;
    }
    if (photoBlob) {
      const path = `photos/${selected}-${crypto.randomUUID()}.jpg`;
      const bytes = new Uint8Array(await photoBlob.arrayBuffer());
      writeStarted = true;
      await api(`contents/${path}`, {
        method: "PUT",
        body: JSON.stringify({
          message: `Add summit photo for ${entry.name}`,
          branch: "main",
          content: encode(bytes),
        }),
      });
      entry.log.photo = {
        url: `https://raw.githubusercontent.com/${repository}/main/${path}`,
        alt: $("photo-alt").value.trim() || `Summit photo of ${entry.name}`,
      };
    }
    const content = encode(
      new TextEncoder().encode(JSON.stringify(updated, null, 2) + "\n"),
    );
    writeStarted = true;
    const result = await api("contents/data.json", {
      method: "PUT",
      body: JSON.stringify({
        message: `Update hiking log: ${entry.name}`,
        branch: "main",
        sha,
        content,
      }),
    });
    data = updated;
    sha = result.content.sha;
    dirty = false;
    renderList();
    showEntry(selected);
    message(
      "Saved. Your update is public and will appear on the tracker after GitHub refreshes it, usually within a few minutes.",
    );
  } catch (error) {
    const uncertain = writeStarted && (!error.status || error.status >= 500);
    if (error.status === 409 || uncertain) {
      needsReload = true;
      $("save").disabled = true;
    }
    message(
      uncertain
        ? "The connection was interrupted, so the save could not be confirmed. Keep a copy of your edits, then reload the latest data before trying again."
        : error.message || "Could not save. Your edits are still here.",
      true,
    );
  } finally {
    saving = false;
    $("editor-fields").disabled = false;
    $("reload").disabled = false;
    $("sign-out").disabled = false;
  }
});

if (!isSecureContext) {
  $("token").disabled = true;
  $("connect").disabled = true;
  $("secure-warning").hidden = false;
}
