lucide.createIcons();
const $ = id => document.getElementById(id);
let point = {}, enrollment, registering = false, profile, poll, locationRequest = 0;
const message = text => $("message").textContent = text;
const maps = (lat, lon) => `https://maps.google.com/?q=${lat},${lon}`;

function locate(position) {
  const coords = position?.coords;
  point = coords ? {lat: coords.latitude, lon: coords.longitude} : {};
  $("locateMe").textContent = coords ? "Remove location" : "Attach my location";
  $("where").textContent = coords
    ? `Sharing ${point.lat.toFixed(5)}, ${point.lon.toFixed(5)} with your next text or SOS.`
    : "Location off. Calls and texts open your phone app; complete the action there.";
  const body = "I need help. Please call me." + (coords ? ` ${maps(point.lat, point.lon)}` : "");
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  $("sms").href = `sms:${ios ? "&" : "?"}body=${encodeURIComponent(body)}`;
}
$("locateMe").onclick = () => {
  const request = ++locationRequest;
  if (point.lat != null) return locate();
  const failed = () => {
    if (request === locationRequest) $("where").textContent = "Location unavailable. You can still send without it.";
  };
  if (!navigator.geolocation) return failed();
  $("where").textContent = "Finding your position…";
  navigator.geolocation.getCurrentPosition(pos => {
    if (request === locationRequest) locate(pos);
  }, failed, {enableHighAccuracy: true, timeout: 10000});
};
locate();

async function api(path, body) {
  const options = body === undefined ? {} : {
    method: "POST", headers: {"Content-Type": "application/json", "X-Satark": "1"},
    body: JSON.stringify(body)
  };
  const response = await fetch(`/api/safety/${path}`, {
    ...options, cache: "no-store", signal: AbortSignal.timeout(10000)
  });
  const data = await response.json();
  if (response.status === 401 && path === "me") return null;
  if (!response.ok) throw Error(typeof data.detail === "string" ? data.detail : "Check the submitted values.");
  return data;
}

function action(id, callback) {
  const node = $(id);
  const form = node.tagName === "FORM";
  node[form ? "onsubmit" : "onclick"] = async event => {
    event.preventDefault();
    const button = form ? node.querySelector("button") : node;
    button.disabled = true;
    message("");
    try { await callback(); }
    catch (error) { message(error.message); }
    finally { button.disabled = false; }
  };
}

function mode(create) {
  registering = create;
  enrollment = null;
  $("signIn").setAttribute("aria-pressed", !create);
  $("signUp").setAttribute("aria-pressed", create);
  $("credentials").hidden = false;
  $("enrollment").hidden = true;
  $("secret").textContent = "";
  $("qr").removeAttribute("src");
  $("password").autocomplete = create ? "new-password" : "current-password";
  $("otpLabel").hidden = $("code").disabled = create;
  $("submit").textContent = create ? "Set up authenticator" : "Sign in";
  $("verifyCode").value = $("code").value = $("password").value = "";
  message("");
}
$("signIn").onclick = () => mode(false);
$("signUp").onclick = () => mode(true);
action("credentials", async () => {
  const credentials = {name: $("name").value, password: $("password").value};
  if (registering) {
    const data = await api("enroll", credentials);
    enrollment = data.token;
    $("qr").src = "data:image/svg+xml;base64," + data.qr;
    $("secret").textContent = data.secret;
    $("credentials").hidden = true;
    $("enrollment").hidden = false;
    $("password").value = "";
  } else {
    await api("login", {...credentials, code: $("code").value});
    mode(false);
    await refresh();
  }
});
action("enrollment", async () => {
  await api("verify", {token: enrollment, code: $("verifyCode").value});
  mode(false);
  await refresh();
});
action("logout", async () => {
  await api("logout", {});
  location.reload();
});
action("invite", async () => {
  const data = await api("invite", {});
  $("inviteCode").textContent = `${data.code} · expires in 10 minutes`;
});
action("pair", async () => {
  await api("pair", {code: $("pairCode").value.trim()});
  $("pairCode").value = "";
  message("Contact connected. Review your recipients before sending.");
  await refresh();
});
const outgoing = () => profile.contacts.filter(c => c.outgoing);
action("send", async () => {
  const names = outgoing().map(c => c.name);
  const dispatch = profile.dispatch && $("dispatch").checked;
  if (dispatch) names.push("configured responder service");
  if (!names.length) return message("Connect a contact first, or call 112 in India.");
  if (!confirm(`Send SOS ${point.lat != null ? "with your location" : "without location"} to ${names.join(", ")}?`)) return;
  try {
    const result = await api("sos", {...point, dispatch, recipients: outgoing().map(c => c.id)});
    message(`SOS saved to ${result.inboxes} contact inbox(es). Check acknowledgments below. In immediate danger, call emergency services.`);
    $("dispatch").checked = false;
    locationRequest++;
    locate();
  } catch (error) {
    message(`SOS not confirmed. ${error.message} Check your alerts and call emergency services.`);
  }
  await refresh();
});

function entry(parent, text) {
  const row = document.createElement("div");
  row.className = "entry";
  row.textContent = text;
  $(parent).append(row);
  return row;
}
function command(row, text, path) {
  const button = document.createElement("button");
  button.textContent = text;
  button.onclick = async () => {
    if (path.startsWith("remove/") && !confirm("Disconnect both directions and remove shared inbox entries?")) return;
    try { await api(path, {}); await refresh(); }
    catch (error) { message(error.message); }
  };
  row.append(button);
}
function render() {
  const user = profile;
  $("greeting").textContent = `Signed in as ${user.name}`;
  $("accountId").textContent = user.id;
  $("dispatchLabel").hidden = !user.dispatch;
  $("targets").textContent = "SOS recipients: " + (outgoing().map(c => c.name).join(", ") || "none");
  $("contacts").replaceChildren();
  for (const c of user.contacts) {
    const row = entry("contacts", c.outgoing ? `Sending to ${c.name}` : `Receiving from ${c.name}`);
    command(row, "Disconnect", `remove/${c.id}`);
  }
  $("alerts").textContent = user.alerts.length ? "" : "No alerts in the last 24 hours.";
  let unread = 0;
  for (const alert of user.alerts) {
    const mine = alert.sender === user.id;
    const date = new Date(alert.created * 1000).toLocaleString();
    const row = entry("alerts", `${mine ? "Sent SOS" : `SOS from ${alert.name}`} · ${date}`);
    if (alert.lat != null) {
      const link = document.createElement("a");
      link.href = maps(alert.lat, alert.lon);
      link.textContent = "View location ↗";
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      row.append(link);
    }
    if (mine) {
      row.append(` · ${alert.replies} acknowledged`);
      if (alert.delivery !== "off") row.append(` · Responder request: ${alert.delivery} (arrival not confirmed)`);
    }
    if (alert.resolved) row.append(" · Resolved");
    else if (mine) command(row, "Mark resolved", `resolve/${alert.id}`);
    else if (alert.acknowledged) row.append(" · Acknowledged");
    else {
      unread++;
      row.classList.add("urgent");
      command(row, "Acknowledge", `ack/${alert.id}`);
    }
  }
  document.title = unread ? `(${unread}) SOS · SATARK` : "SATARK · SOS & account";
}

let revision = 0;
async function refresh() {
  const current = ++revision;
  clearTimeout(poll);
  try {
    const user = await api("me");
    if (revision !== current) return;
    if ($("message").textContent.startsWith("Connection lost.")) message("");
    $("access").hidden = !!user;
    $("account").hidden = $("logout").hidden = !user;
    if (!profile && location.hash === "#access") {
      $(user ? "account" : "access").scrollIntoView({block: "start"});
    }
    if (profile && profile.id !== user?.id) return location.reload();
    if (user && JSON.stringify(profile) !== JSON.stringify(user)) {
      profile = user;
      render();
    }
  } catch {
    message("Connection lost. Alert status may be outdated. Retrying…");
  } finally {
    if (revision === current && (profile || $("access").hidden)) poll = setTimeout(refresh, 5000);
  }
}
window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
if (document.body.hasAttribute("data-pages")) $("staticNote").hidden = false;
else refresh();
