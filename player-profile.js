// Display names belong to the player's own leaderboard record, not their email.
// This module is shared by every page. Only the name field is ever written.
import { getFirestore, doc, getDoc, setDoc } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-firestore.js";

export function validDisplayName(value) {
  return typeof value === "string" && value === value.trim() && /^[A-Za-z0-9][A-Za-z0-9 _-]{0,22}[A-Za-z0-9]$/.test(value);
}
export function leaderboardName(player) {
  return validDisplayName(player?.displayName) ? player.displayName : "Player";
}

export function installPlayerProfile(app, auth) {
  const db = getFirestore(app);
  const guest = document.getElementById("userStatus");
  const button = document.createElement("button");
  button.type = "button";
  button.id = "profileBtn";
  button.className = "zpg-profile-button";
  button.hidden = true;
  button.innerHTML = '<span class="profile-button-label">My profile</span><strong class="profile-button-name">Choose name</strong>';
  guest.after(button);
  const label = button.querySelector(".profile-button-name");
  const style = document.createElement("link");
  style.rel = "stylesheet";
  style.href = new URL("./profile.css", import.meta.url).href;
  document.head.append(style);

  const dialog = document.createElement("dialog");
  dialog.id = "profileDialog";
  dialog.className = "zpg-profile-dialog";
  dialog.setAttribute("aria-labelledby", "profileTitle");
  dialog.innerHTML = `
    <form id="profileForm" novalidate>
      <button class="profile-close" type="button" aria-label="Close profile">×</button>
      <h2 id="profileTitle">My profile</h2>
      <p class="profile-intro">Choose the name other hockey fans will see on the leaderboard.</p>
      <label for="profileName">Display name</label>
      <input id="profileName" name="displayName" type="text" maxlength="24" autocomplete="nickname" placeholder="e.g. The Warden" aria-describedby="profileHelp" required>
      <p id="profileHelp" class="profile-help">2–24 letters or numbers, with spaces, hyphens or underscores inside. Use a nickname, not your email address. Names don't have to be unique.</p>
      <p id="profileMessage" class="profile-message" role="status" aria-live="polite"></p>
      <div class="profile-actions">
        <button class="profile-cancel" type="button">Close</button>
        <button id="saveProfileName" class="profile-save" type="submit">Save name</button>
      </div>
    </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector("form");
  const input = dialog.querySelector("#profileName");
  const save = dialog.querySelector("#saveProfileName");
  const message = dialog.querySelector("#profileMessage");
  const closeButtons = [...dialog.querySelectorAll(".profile-close, .profile-cancel")];
  let uid = null, name = "", loaded = false, loading = null, saving = false, epoch = 0;
  let previousFocus = null;

  function current(owner, token) {
    return uid === owner && auth.currentUser?.uid === owner && token === epoch;
  }
  function status(text = "", kind = "") {
    message.textContent = text;
    message.dataset.kind = kind;
  }
  function renderHeader() {
    guest.hidden = !!uid;
    guest.textContent = "Guest";
    button.hidden = !uid;
    label.textContent = name || (loaded ? "Choose name" : "Signed in");
    button.title = name ? "Edit your public display name" : "Choose your public display name";
    button.setAttribute("aria-label", name ? "My profile: " + name : "My profile: choose display name");
  }
  function syncControls() {
    input.disabled = !loaded || saving;
    save.disabled = !loaded || saving || input.value.trim() === name;
    closeButtons.forEach(b => b.disabled = saving);
    save.textContent = saving ? "Saving…" : "Save name";
  }
  function close(force = false) {
    if ((!saving || force) && dialog.open) dialog.close();
  }
  function sync(account) {
    const next = account?.uid || null;
    if ((auth.currentUser?.uid || null) !== next) return Promise.resolve("");
    if (uid === next && (loaded || loading)) return loading || Promise.resolve(name);
    if (uid !== next) {
      epoch++;
      close(true);
      uid = next;
      name = "";
      loaded = false;
      loading = null;
      saving = false;
      input.value = "";
      status();
    }
    renderHeader();
    if (!uid) return Promise.resolve("");
    const owner = uid, token = epoch;
    loading = (async () => {
      try {
        const snap = await getDoc(doc(db, "leaderboard", owner));
        if (!current(owner, token)) return "";
        const value = snap.exists() ? snap.data().displayName : "";
        name = validDisplayName(value) ? value : "";
        loaded = true;
        renderHeader();
        return name;
      } catch (error) {
        if (current(owner, token)) {
          console.error("Could not load player display name", error);
          loaded = false;
          renderHeader();
        }
        return "";
      } finally {
        if (current(owner, token)) loading = null;
      }
    })();
    return loading;
  }
  async function open(account = auth.currentUser, onlyMissing = false) {
    if (!account || auth.currentUser?.uid !== account.uid) return;
    await sync(account);
    if (auth.currentUser?.uid !== account.uid || uid !== account.uid) return;
    if (onlyMissing && (!loaded || name)) return;
    if (dialog.open) return;
    previousFocus = document.activeElement;
    input.value = name;
    status(loaded ? "" : "Couldn't load your profile. Close this window and try again.", loaded ? "" : "error");
    syncControls();
    dialog.showModal();
    if (loaded) input.focus();
  }

  button.addEventListener("click", () => open());
  closeButtons.forEach(b => b.addEventListener("click", () => close()));
  dialog.addEventListener("cancel", e => { if (saving) e.preventDefault(); });
  dialog.addEventListener("close", () => {
    if (previousFocus?.isConnected && !previousFocus.hidden) previousFocus.focus();
    else if (!button.hidden) button.focus();
  });
  input.addEventListener("input", () => { status(); syncControls(); });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (saving || !loaded || !uid || auth.currentUser?.uid !== uid) return;
    const value = input.value.trim();
    if (!validDisplayName(value)) {
      status("Please enter 2–24 characters using the allowed format.", "error");
      input.focus();
      return;
    }
    if (value === name) { close(); return; }
    const owner = uid, token = epoch;
    saving = true;
    status();
    syncControls();
    try {
      // Merge prevents replacing points, counts or any other existing field.
      await setDoc(doc(db, "leaderboard", owner), { displayName: value }, { merge: true });
      if (!current(owner, token)) return;
      name = value;
      input.value = value;
      renderHeader();
      status("Display name saved!", "success");
      document.dispatchEvent(new CustomEvent("zpg-profile-changed", { detail: { uid: owner } }));
    } catch (error) {
      if (!current(owner, token)) return;
      console.error("Could not save player display name", error);
      status("Couldn't save your name. Please try again.", "error");
    } finally {
      if (current(owner, token)) {
        saving = false;
        syncControls();
      }
    }
  });
  renderHeader();
  return { sync, offerName: account => open(account, true) };
}
